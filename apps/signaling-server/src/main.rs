use signaling_server::build_router;
use signaling_server::state::AppState;
use std::net::SocketAddr;
use tracing::info;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "signaling_server=info,tower_http=info".into()),
        )
        .init();

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8787);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let state = AppState::new(AppState::default_ice_servers_from_env());

    info!("VeloDesk signaling server listening on ws://{addr}/ws");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind signaling port");
    axum::serve(listener, build_router(state))
        .await
        .expect("signaling server failed");
}

#[cfg(test)]
mod tests {
    use futures_util::{SinkExt, StreamExt};
    use remote_core::{
        compute_challenge_proof, compute_salted_hash, generate_nonce, generate_salt, AuthMode,
        DisplaySummary, IceServerConfig, Platform, SignalingMessage,
    };
    use signaling_server::build_router;
    use signaling_server::state::AppState;
    use tokio_tungstenite::{connect_async, tungstenite::Message as WsMsg};

    async fn spawn_test_server() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = AppState::new(vec![IceServerConfig {
            urls: vec!["stun:stun.l.google.com:19302".into()],
            username: None,
            credential: None,
        }]);
        tokio::spawn(async move {
            axum::serve(listener, build_router(state)).await.unwrap();
        });
        format!("ws://{addr}/ws")
    }

    async fn send_sig<S>(sink: &mut S, msg: &SignalingMessage)
    where
        S: futures_util::Sink<WsMsg> + Unpin,
        <S as futures_util::Sink<WsMsg>>::Error: std::fmt::Debug,
    {
        let txt = serde_json::to_string(msg).unwrap();
        sink.send(WsMsg::Text(txt.into())).await.unwrap();
    }

    async fn recv_sig<S>(stream: &mut S) -> SignalingMessage
    where
        S: futures_util::Stream<Item = Result<WsMsg, tokio_tungstenite::tungstenite::Error>>
            + Unpin,
    {
        loop {
            let item = stream.next().await.unwrap().unwrap();
            if let WsMsg::Text(txt) = item {
                return serde_json::from_str(&txt).unwrap();
            }
        }
    }

    #[tokio::test]
    async fn full_signaling_handshake_and_rtc_relay() {
        let ws_url = spawn_test_server().await;

        let (host_ws, _) = connect_async(&ws_url).await.unwrap();
        let (mut host_tx, mut host_rx) = host_ws.split();

        let (viewer_ws, _) = connect_async(&ws_url).await.unwrap();
        let (mut viewer_tx, mut viewer_rx) = viewer_ws.split();

        send_sig(
            &mut host_tx,
            &SignalingMessage::Register {
                device_id: "111222333".into(),
                device_name: "Host-PC".into(),
                platform: Platform::Windows,
                version: "0.1.0".into(),
                unattended_enabled: true,
            },
        )
        .await;
        assert!(matches!(
            recv_sig(&mut host_rx).await,
            SignalingMessage::Registered { .. }
        ));

        send_sig(
            &mut viewer_tx,
            &SignalingMessage::Register {
                device_id: "444555666".into(),
                device_name: "Viewer-Mac".into(),
                platform: Platform::Macos,
                version: "0.1.0".into(),
                unattended_enabled: false,
            },
        )
        .await;
        assert!(matches!(
            recv_sig(&mut viewer_rx).await,
            SignalingMessage::Registered { .. }
        ));

        let sid = "sess-123".to_string();
        send_sig(
            &mut viewer_tx,
            &SignalingMessage::ConnectRequest {
                session_id: sid.clone(),
                target_id: "111 222 333".into(),
                viewer_id: "444555666".into(),
                viewer_name: "Viewer-Mac".into(),
                mode: AuthMode::PinOrPassword,
            },
        )
        .await;

        let req = recv_sig(&mut host_rx).await;
        assert!(matches!(req, SignalingMessage::ConnectRequest { .. }));

        let salt = generate_salt();
        let nonce = generate_nonce();
        let expected_hash = compute_salted_hash("654321", &salt);

        send_sig(
            &mut host_tx,
            &SignalingMessage::ConnectChallenge {
                session_id: sid.clone(),
                target_id: "444555666".into(),
                salt: salt.clone(),
                nonce: nonce.clone(),
                unattended_available: true,
            },
        )
        .await;

        let ch = recv_sig(&mut viewer_rx).await;
        let (s_salt, s_nonce) = match ch {
            SignalingMessage::ConnectChallenge { salt, nonce, .. } => (salt, nonce),
            other => panic!("unexpected: {other:?}"),
        };

        let viewer_hash = compute_salted_hash("654321", &s_salt);
        let proof = compute_challenge_proof(&viewer_hash, &sid, &s_nonce);

        send_sig(
            &mut viewer_tx,
            &SignalingMessage::ConnectAuth {
                session_id: sid.clone(),
                target_id: "111222333".into(),
                proof,
            },
        )
        .await;

        let auth_msg = recv_sig(&mut host_rx).await;
        let received_proof = match auth_msg {
            SignalingMessage::ConnectAuth { proof, .. } => proof,
            other => panic!("unexpected: {other:?}"),
        };
        assert!(remote_core::verify_challenge_proof(
            &expected_hash,
            &sid,
            &nonce,
            &received_proof
        ));

        send_sig(
            &mut host_tx,
            &SignalingMessage::ConnectAccepted {
                session_id: sid.clone(),
                target_id: "444555666".into(),
                host_name: "Host-PC".into(),
                host_platform: Platform::Windows,
                monitors: vec![DisplaySummary {
                    index: 0,
                    name: "Primary".into(),
                    width: 1920,
                    height: 1080,
                    is_primary: true,
                }],
            },
        )
        .await;

        assert!(matches!(
            recv_sig(&mut viewer_rx).await,
            SignalingMessage::ConnectAccepted { .. }
        ));

        send_sig(
            &mut viewer_tx,
            &SignalingMessage::RtcOffer {
                session_id: sid.clone(),
                target_id: "111222333".into(),
                sdp: "v=0\r\n...".into(),
            },
        )
        .await;
        assert!(matches!(
            recv_sig(&mut host_rx).await,
            SignalingMessage::RtcOffer { .. }
        ));
    }

    #[tokio::test]
    async fn offline_target_is_rejected() {
        let ws_url = spawn_test_server().await;
        let (viewer_ws, _) = connect_async(&ws_url).await.unwrap();
        let (mut viewer_tx, mut viewer_rx) = viewer_ws.split();

        send_sig(
            &mut viewer_tx,
            &SignalingMessage::Register {
                device_id: "444555666".into(),
                device_name: "Viewer-Mac".into(),
                platform: Platform::Macos,
                version: "0.1.0".into(),
                unattended_enabled: false,
            },
        )
        .await;
        let _ = recv_sig(&mut viewer_rx).await;

        send_sig(
            &mut viewer_tx,
            &SignalingMessage::ConnectRequest {
                session_id: "sess-off".into(),
                target_id: "999888777".into(),
                viewer_id: "444555666".into(),
                viewer_name: "Viewer-Mac".into(),
                mode: AuthMode::PinOrPassword,
            },
        )
        .await;

        match recv_sig(&mut viewer_rx).await {
            SignalingMessage::ConnectRejected { reason, .. } => {
                assert!(reason.contains("offline"));
            }
            other => panic!("expected ConnectRejected, got {other:?}"),
        }
    }
}
