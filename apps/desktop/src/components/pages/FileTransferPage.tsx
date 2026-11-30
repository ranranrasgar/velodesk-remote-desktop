import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ExternalLink,
  File,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Laptop,
  Lock,
  Monitor,
  Pause,
  PhoneOff,
  Play,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import type {
  DriveVolumeInfo,
  FsEntryInfo,
  HostIdentity,
  LanPeerInfo,
  LocalFsListResult,
  OutgoingViewerSession,
  TransferQueueItem,
} from "../../lib/types";
import {
  formatBytes,
  formatDeskId,
  formatUnixDate,
} from "../../lib/format";

interface FileTransferPageProps {
  identity: HostIdentity;
  lanPeers: LanPeerInfo[];
  outgoingSessions: OutgoingViewerSession[];
  activeOutgoingId: string | null;
  queue: TransferQueueItem[];
  onSelectSession: (sessionId: string) => void;
  onSwitchToRemote: (sessionId: string) => void;
  onDisconnect: (sessionId: string) => void;
  onLockRemote: (sessionId: string) => void;
  onConnect: (opts: { targetInput: string; mode: "remote" | "files" }) => void;
  onListRemoteDir: (
    sessionId: string,
    path: string | null
  ) => Promise<LocalFsListResult>;
  onRemoteMkdir: (
    sessionId: string,
    parentDir: string,
    folderName: string
  ) => Promise<{ ok: boolean; message: string }>;
  onRemoteDelete: (
    sessionId: string,
    path: string
  ) => Promise<{ ok: boolean; message: string }>;
  onUploadFile: (
    sessionId: string,
    localPath: string,
    remoteDir: string,
    fileName: string,
    size: number
  ) => Promise<void>;
  onDownloadFile: (
    sessionId: string,
    remotePath: string,
    fileName: string,
    size: number,
    localDir: string
  ) => Promise<void>;
  onTogglePauseTransfer: (transferId: string) => void;
  onCancelTransfer: (transferId: string) => void;
  onClearFinishedTransfers: () => void;
  onClearTransferHistory: () => Promise<void>;
}

function fileIconBadge(name: string, isDir: boolean) {
  if (isDir) {
    return (
      <Folder className="h-4 w-4 shrink-0 fill-amber-400 text-amber-500" />
    );
  }
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") {
    return (
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-rose-500 text-[8px] font-bold text-white">
        PDF
      </span>
    );
  }
  if (["xlsx", "xls", "csv"].includes(ext)) {
    return (
      <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-600" />
    );
  }
  if (["docx", "doc", "txt", "md"].includes(ext)) {
    return <FileText className="h-4 w-4 shrink-0 text-blue-600" />;
  }
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) {
    return <FileArchive className="h-4 w-4 shrink-0 text-slate-600" />;
  }
  return <File className="h-4 w-4 shrink-0 text-slate-500" />;
}

function activeDriveMetrics(
  drives: DriveVolumeInfo[],
  currentPath: string
): { label: string; used: number; total: number; pct: number } | null {
  if (drives.length === 0) return null;
  const matched =
    drives.find((d) =>
      currentPath.toLowerCase().startsWith(d.root_path.toLowerCase())
    ) ?? drives[0];
  if (!matched || matched.total_bytes <= 0) return null;
  const used = Math.max(0, matched.total_bytes - matched.free_bytes);
  const pct = Math.min(100, Math.round((used / matched.total_bytes) * 100));
  return {
    label: matched.name,
    used,
    total: matched.total_bytes,
    pct,
  };
}

export function FileTransferPage({
  identity,
  lanPeers,
  outgoingSessions,
  activeOutgoingId,
  queue,
  onSelectSession,
  onSwitchToRemote,
  onDisconnect,
  onLockRemote,
  onConnect,
  onListRemoteDir,
  onRemoteMkdir,
  onRemoteDelete,
  onUploadFile,
  onDownloadFile,
  onTogglePauseTransfer,
  onCancelTransfer,
  onClearFinishedTransfers,
  onClearTransferHistory,
}: FileTransferPageProps) {
  const connectedSessions = useMemo(
    () => outgoingSessions.filter((s) => s.status === "connected"),
    [outgoingSessions]
  );

  const activeSession =
    connectedSessions.find((s) => s.sessionId === activeOutgoingId) ??
    connectedSessions[0] ??
    null;

  // Local pane state
  const [localDir, setLocalDir] = useState<LocalFsListResult | null>(null);
  const [localPathInput, setLocalPathInput] = useState("");
  const [localHistory, setLocalHistory] = useState<string[]>([]);
  const [localHistIdx, setLocalHistIdx] = useState(-1);
  const [localChecked, setLocalChecked] = useState<Set<string>>(new Set());
  const [localLoading, setLocalLoading] = useState(false);

  // Remote pane state
  const [remoteDir, setRemoteDir] = useState<LocalFsListResult | null>(null);
  const [remotePathInput, setRemotePathInput] = useState("");
  const [remoteHistory, setRemoteHistory] = useState<string[]>([]);
  const [remoteHistIdx, setRemoteHistIdx] = useState(-1);
  const [remoteChecked, setRemoteChecked] = useState<Set<string>>(new Set());
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  // Inspector selection & folder prompt
  const [inspected, setInspected] = useState<{
    side: "local" | "remote";
    entry: FsEntryInfo;
  } | null>(null);
  const [newFolderSide, setNewFolderSide] = useState<"local" | "remote" | null>(
    null
  );
  const [newFolderName, setNewFolderName] = useState("");
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const loadLocal = useCallback(
    async (path: string | null, pushHistory = true) => {
      setLocalLoading(true);
      try {
        const res = await invoke<LocalFsListResult>("fs_list_local", {
          path,
        });
        setLocalDir(res);
        setLocalPathInput(res.current_path);
        setLocalChecked(new Set());
        if (pushHistory && res.current_path) {
          setLocalHistory((prev) => {
            const next = prev.slice(0, localHistIdx + 1);
            if (next[next.length - 1] !== res.current_path) {
              next.push(res.current_path);
              setLocalHistIdx(next.length - 1);
            }
            return next;
          });
        }
      } catch (e) {
        setStatusNote(`Gagal memuat folder lokal: ${String(e)}`);
      } finally {
        setLocalLoading(false);
      }
    },
    [localHistIdx]
  );

  const loadRemote = useCallback(
    async (sessionId: string, path: string | null, pushHistory = true) => {
      setRemoteLoading(true);
      setRemoteError(null);
      try {
        const res = await onListRemoteDir(sessionId, path);
        setRemoteDir(res);
        setRemotePathInput(res.current_path);
        setRemoteChecked(new Set());
        if (res.error) setRemoteError(res.error);
        if (pushHistory && res.current_path) {
          setRemoteHistory((prev) => {
            const next = prev.slice(0, remoteHistIdx + 1);
            if (next[next.length - 1] !== res.current_path) {
              next.push(res.current_path);
              setRemoteHistIdx(next.length - 1);
            }
            return next;
          });
        }
      } catch (e) {
        setRemoteError(String(e));
      } finally {
        setRemoteLoading(false);
      }
    },
    [onListRemoteDir, remoteHistIdx]
  );

  // Initial local browse
  useEffect(() => {
    void loadLocal(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load remote directory when active connected session changes
  useEffect(() => {
    if (!activeSession) {
      setRemoteDir(null);
      setRemotePathInput("");
      return;
    }
    setRemoteHistory([]);
    setRemoteHistIdx(-1);
    void loadRemote(activeSession.sessionId, null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSession?.sessionId]);

  const localDriveMetric = useMemo(
    () =>
      localDir
        ? activeDriveMetrics(localDir.drives, localDir.current_path)
        : null,
    [localDir]
  );
  const remoteDriveMetric = useMemo(
    () =>
      remoteDir
        ? activeDriveMetrics(remoteDir.drives, remoteDir.current_path)
        : null,
    [remoteDir]
  );

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim() || !newFolderSide) return;
    if (newFolderSide === "local" && localDir) {
      await invoke("fs_create_folder", {
        parentDir: localDir.current_path,
        folderName: newFolderName.trim(),
      });
      await loadLocal(localDir.current_path, false);
    } else if (newFolderSide === "remote" && activeSession && remoteDir) {
      const res = await onRemoteMkdir(
        activeSession.sessionId,
        remoteDir.current_path,
        newFolderName.trim()
      );
      if (!res.ok) setStatusNote(res.message);
      await loadRemote(activeSession.sessionId, remoteDir.current_path, false);
    }
    setNewFolderSide(null);
    setNewFolderName("");
  };

  const handleDeleteSide = async (side: "local" | "remote") => {
    if (side === "local" && localDir) {
      const paths = Array.from(localChecked);
      if (paths.length === 0) return;
      for (const p of paths) {
        await invoke("fs_delete_local", { path: p });
      }
      await loadLocal(localDir.current_path, false);
    } else if (side === "remote" && activeSession && remoteDir) {
      const paths = Array.from(remoteChecked);
      if (paths.length === 0) return;
      for (const p of paths) {
        const res = await onRemoteDelete(activeSession.sessionId, p);
        if (!res.ok) setStatusNote(res.message);
      }
      await loadRemote(activeSession.sessionId, remoteDir.current_path, false);
    }
  };

  const handleSendSelectedToRemote = async () => {
    if (!activeSession || !localDir || !remoteDir) return;
    const filesToSend = localDir.entries.filter(
      (e) =>
        !e.is_dir &&
        (localChecked.has(e.path) ||
          (localChecked.size === 0 &&
            inspected?.side === "local" &&
            inspected.entry.path === e.path))
    );
    if (filesToSend.length === 0) {
      setStatusNote("Pilih minimal satu file lokal untuk dikirim.");
      return;
    }
    for (const f of filesToSend) {
      await onUploadFile(
        activeSession.sessionId,
        f.path,
        remoteDir.current_path,
        f.name,
        f.size
      );
    }
    await loadRemote(activeSession.sessionId, remoteDir.current_path, false);
  };

  const handleFetchSelectedToLocal = async () => {
    if (!activeSession || !localDir || !remoteDir) return;
    const filesToFetch = remoteDir.entries.filter(
      (e) =>
        !e.is_dir &&
        (remoteChecked.has(e.path) ||
          (remoteChecked.size === 0 &&
            inspected?.side === "remote" &&
            inspected.entry.path === e.path))
    );
    if (filesToFetch.length === 0) {
      setStatusNote("Pilih minimal satu file remote untuk diambil.");
      return;
    }
    for (const f of filesToFetch) {
      await onDownloadFile(
        activeSession.sessionId,
        f.path,
        f.name,
        f.size,
        localDir.current_path
      );
    }
    await loadLocal(localDir.current_path, false);
  };

  const toggleCheck = (
    setFn: React.Dispatch<React.SetStateAction<Set<string>>>,
    path: string
  ) => {
    setFn((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Connected Peer Top Bar OR Connect Prompt */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white px-5 py-3 shadow-xs">
        {activeSession ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#163A70]">
                <Monitor className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-[#0F274A]">
                    Terhubung ke: {activeSession.hostName}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                    ● Terhubung
                  </span>
                </div>
                <div className="text-[11px] text-slate-500">
                  {activeSession.hostIp} · {activeSession.hostPlatform}
                </div>
              </div>

              {connectedSessions.length > 1 && (
                <select
                  value={activeSession.sessionId}
                  onChange={(e) => onSelectSession(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                >
                  {connectedSessions.map((s) => (
                    <option key={s.sessionId} value={s.sessionId}>
                      {s.hostName} ({formatDeskId(s.targetId)})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => onSwitchToRemote(activeSession.sessionId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Monitor className="h-3.5 w-3.5" />
                Kontrol Layar
              </button>
              <button className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-1.5 text-xs font-semibold text-white">
                <FolderOpen className="h-3.5 w-3.5" />
                Transfer File
              </button>
              <button
                onClick={() => onLockRemote(activeSession.sessionId)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                title="Kunci layar perangkat tujuan"
              >
                <Lock className="h-3.5 w-3.5" />
                Kunci
              </button>
              <button
                onClick={() => onDisconnect(activeSession.sessionId)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
              >
                <PhoneOff className="h-3.5 w-3.5" />
                Putuskan
              </button>
            </div>
          </>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-[#0F274A]">
                Belum Ada Koneksi Remote Aktif
              </div>
              <div className="text-[11px] text-slate-500">
                Pilih perangkat online di bawah ini atau hubungkan dari Beranda
                untuk menjelajahi & mentransfer file dua arah.
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {lanPeers.slice(0, 3).map((peer) => (
                <button
                  key={peer.device_id}
                  onClick={() =>
                    onConnect({ targetInput: peer.device_id, mode: "files" })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1e4b8f]"
                >
                  <Play className="h-3 w-3 fill-current" />
                  {peer.device_name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {statusNote && (
        <div className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          <span>{statusNote}</span>
          <button onClick={() => setStatusNote(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Dual-Pane Explorer + Right File Detail */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Dual Panes + Center Action Buttons */}
        <div className="flex flex-col gap-3 lg:flex-row xl:col-span-9">
          {/* LEFT: Perangkat Lokal (Host) */}
          <div className="flex min-w-0 flex-1 flex-col rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Laptop className="h-4 w-4 text-[#163A70]" />
                <div>
                  <div className="text-xs font-bold text-[#0F274A]">
                    Perangkat Lokal (Host)
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {identity.device_name}
                  </div>
                </div>
              </div>
              {localDriveMetric && (
                <div className="text-right">
                  <div className="text-[10px] font-semibold text-slate-600">
                    {localDriveMetric.label}: {formatBytes(localDriveMetric.used)}{" "}
                    / {formatBytes(localDriveMetric.total)}
                  </div>
                  <div className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-[#1D4ED8]"
                      style={{ width: `${localDriveMetric.pct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Local Path Navigation Bar */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => {
                  if (localHistIdx > 0) {
                    const idx = localHistIdx - 1;
                    setLocalHistIdx(idx);
                    void loadLocal(localHistory[idx], false);
                  }
                }}
                disabled={localHistIdx <= 0}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                title="Kembali"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => {
                  if (localHistIdx < localHistory.length - 1) {
                    const idx = localHistIdx + 1;
                    setLocalHistIdx(idx);
                    void loadLocal(localHistory[idx], false);
                  }
                }}
                disabled={localHistIdx >= localHistory.length - 1}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                title="Maju"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() =>
                  localDir?.parent_path && void loadLocal(localDir.parent_path)
                }
                disabled={!localDir?.parent_path}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                title="Naik satu folder"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>

              {localDir && localDir.drives.length > 0 && (
                <select
                  value=""
                  onChange={(e) =>
                    e.target.value && void loadLocal(e.target.value)
                  }
                  className="rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] font-semibold text-slate-700"
                >
                  <option value="">Drive</option>
                  {localDir.drives.map((d) => (
                    <option key={d.root_path} value={d.root_path}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}

              <input
                value={localPathInput}
                onChange={(e) => setLocalPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void loadLocal(localPathInput);
                }}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-[#F8FAFD] px-2.5 py-1 font-mono text-[11px] text-slate-700 focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
              />
              <button
                onClick={() => void loadLocal(localDir?.current_path ?? null, false)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
                title="Muat ulang"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    localLoading ? "animate-spin" : ""
                  }`}
                />
              </button>
              <button
                onClick={() => setNewFolderSide("local")}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"
                title="Buat Folder Baru"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              {localChecked.size > 0 && (
                <button
                  onClick={() => void handleDeleteSide("local")}
                  className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100"
                  title="Hapus item terpilih"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {newFolderSide === "local" && (
              <form
                onSubmit={handleCreateFolder}
                className="mt-2 flex gap-1.5 rounded-xl bg-slate-50 p-2"
              >
                <input
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Nama folder baru..."
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-[#163A70] px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  Buat
                </button>
                <button
                  type="button"
                  onClick={() => setNewFolderSide(null)}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-[11px]"
                >
                  Batal
                </button>
              </form>
            )}

            {/* Local File Table */}
            <div className="mt-2.5 h-72 overflow-y-auto rounded-xl border border-slate-200/80">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-500">
                  <tr>
                    <th className="w-7 px-2 py-2" />
                    <th className="py-2 pr-2">Nama</th>
                    <th className="py-2 pr-2">Ukuran</th>
                    <th className="py-2 pr-2">Diubah</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {localDir?.entries.map((entry) => {
                    const checked = localChecked.has(entry.path);
                    const isSel =
                      inspected?.side === "local" &&
                      inspected.entry.path === entry.path;
                    return (
                      <tr
                        key={entry.path}
                        onClick={() =>
                          setInspected({ side: "local", entry })
                        }
                        onDoubleClick={() => {
                          if (entry.is_dir) void loadLocal(entry.path);
                        }}
                        className={`cursor-pointer transition-colors ${
                          isSel || checked
                            ? "bg-[#EEF4FF]"
                            : "hover:bg-[#F8FAFD]"
                        }`}
                      >
                        <td
                          className="px-2 py-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              toggleCheck(setLocalChecked, entry.path)
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300"
                          />
                        </td>
                        <td className="py-1.5 pr-2">
                          <div className="flex items-center gap-2 font-medium text-slate-800">
                            {fileIconBadge(entry.name, entry.is_dir)}
                            <span className="max-w-40 truncate">
                              {entry.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-1.5 pr-2 text-[11px] text-slate-500">
                          {entry.is_dir ? "—" : formatBytes(entry.size)}
                        </td>
                        <td className="py-1.5 pr-2 text-[10px] text-slate-400">
                          {formatUnixDate(entry.modified_unix)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* CENTER ACTION BUTTONS (Kirim -> / <- Ambil) */}
          <div className="flex shrink-0 flex-row items-center justify-center gap-2 lg:flex-col">
            <button
              onClick={() => void handleSendSelectedToRemote()}
              disabled={!activeSession || remoteLoading}
              className="inline-flex flex-col items-center gap-1 rounded-xl bg-[#163A70] px-3 py-2.5 text-[11px] font-semibold text-white shadow-xs hover:bg-[#1e4b8f] disabled:opacity-40"
              title="Kirim file lokal ke folder remote aktif"
            >
              <ArrowRight className="h-4 w-4" />
              <span>Kirim</span>
            </button>
            <button
              onClick={() => void handleFetchSelectedToLocal()}
              disabled={!activeSession || remoteLoading}
              className="inline-flex flex-col items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-[11px] font-semibold text-slate-700 shadow-xs hover:bg-slate-50 disabled:opacity-40"
              title="Ambil file remote ke folder lokal aktif"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Ambil</span>
            </button>
          </div>

          {/* RIGHT: Perangkat Jarak Jauh (Remote) */}
          <div className="flex min-w-0 flex-1 flex-col rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Monitor className="h-4 w-4 text-[#163A70]" />
                <div>
                  <div className="text-xs font-bold text-[#0F274A]">
                    Perangkat Jarak Jauh (Remote)
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {activeSession?.hostName ?? "Belum terhubung"}
                  </div>
                </div>
              </div>
              {remoteDriveMetric && (
                <div className="text-right">
                  <div className="text-[10px] font-semibold text-slate-600">
                    {remoteDriveMetric.label}:{" "}
                    {formatBytes(remoteDriveMetric.used)} /{" "}
                    {formatBytes(remoteDriveMetric.total)}
                  </div>
                  <div className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-[#1D4ED8]"
                      style={{ width: `${remoteDriveMetric.pct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Remote Path Navigation Bar */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => {
                  if (activeSession && remoteHistIdx > 0) {
                    const idx = remoteHistIdx - 1;
                    setRemoteHistIdx(idx);
                    void loadRemote(
                      activeSession.sessionId,
                      remoteHistory[idx],
                      false
                    );
                  }
                }}
                disabled={!activeSession || remoteHistIdx <= 0}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => {
                  if (
                    activeSession &&
                    remoteHistIdx < remoteHistory.length - 1
                  ) {
                    const idx = remoteHistIdx + 1;
                    setRemoteHistIdx(idx);
                    void loadRemote(
                      activeSession.sessionId,
                      remoteHistory[idx],
                      false
                    );
                  }
                }}
                disabled={
                  !activeSession || remoteHistIdx >= remoteHistory.length - 1
                }
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() =>
                  activeSession &&
                  remoteDir?.parent_path &&
                  void loadRemote(
                    activeSession.sessionId,
                    remoteDir.parent_path
                  )
                }
                disabled={!activeSession || !remoteDir?.parent_path}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>

              {remoteDir && remoteDir.drives.length > 0 && (
                <select
                  value=""
                  onChange={(e) =>
                    activeSession &&
                    e.target.value &&
                    void loadRemote(activeSession.sessionId, e.target.value)
                  }
                  className="rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] font-semibold text-slate-700"
                >
                  <option value="">Drive</option>
                  {remoteDir.drives.map((d) => (
                    <option key={d.root_path} value={d.root_path}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}

              <input
                disabled={!activeSession}
                value={remotePathInput}
                onChange={(e) => setRemotePathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && activeSession) {
                    void loadRemote(activeSession.sessionId, remotePathInput);
                  }
                }}
                placeholder="Path remote..."
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-[#F8FAFD] px-2.5 py-1 font-mono text-[11px] text-slate-700 focus:border-[#1D4ED8] focus:bg-white focus:outline-none disabled:opacity-50"
              />
              <button
                disabled={!activeSession}
                onClick={() =>
                  activeSession &&
                  void loadRemote(
                    activeSession.sessionId,
                    remoteDir?.current_path ?? null,
                    false
                  )
                }
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${
                    remoteLoading ? "animate-spin" : ""
                  }`}
                />
              </button>
              <button
                disabled={!activeSession}
                onClick={() => setNewFolderSide("remote")}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                title="Buat Folder Baru di Remote"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
              {remoteChecked.size > 0 && (
                <button
                  onClick={() => void handleDeleteSide("remote")}
                  className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100"
                  title="Hapus file remote terpilih"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {newFolderSide === "remote" && (
              <form
                onSubmit={handleCreateFolder}
                className="mt-2 flex gap-1.5 rounded-xl bg-slate-50 p-2"
              >
                <input
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Nama folder baru di remote..."
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-[#163A70] px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  Buat
                </button>
                <button
                  type="button"
                  onClick={() => setNewFolderSide(null)}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-[11px]"
                >
                  Batal
                </button>
              </form>
            )}

            <div className="mt-2.5 h-72 overflow-y-auto rounded-xl border border-slate-200/80">
              {!activeSession ? (
                <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
                  <HardDrive className="mb-2 h-6 w-6 text-slate-300" />
                  Hubungkan ke perangkat jarak jauh untuk menjelajahi folder &
                  file secara langsung.
                </div>
              ) : remoteError ? (
                <div className="p-4 text-xs text-rose-600">{remoteError}</div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-500">
                    <tr>
                      <th className="w-7 px-2 py-2" />
                      <th className="py-2 pr-2">Nama</th>
                      <th className="py-2 pr-2">Ukuran</th>
                      <th className="py-2 pr-2">Diubah</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {remoteDir?.entries.map((entry) => {
                      const checked = remoteChecked.has(entry.path);
                      const isSel =
                        inspected?.side === "remote" &&
                        inspected.entry.path === entry.path;
                      return (
                        <tr
                          key={entry.path}
                          onClick={() =>
                            setInspected({ side: "remote", entry })
                          }
                          onDoubleClick={() => {
                            if (entry.is_dir && activeSession) {
                              void loadRemote(
                                activeSession.sessionId,
                                entry.path
                              );
                            }
                          }}
                          className={`cursor-pointer transition-colors ${
                            isSel || checked
                              ? "bg-[#EEF4FF]"
                              : "hover:bg-[#F8FAFD]"
                          }`}
                        >
                          <td
                            className="px-2 py-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleCheck(setRemoteChecked, entry.path)
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                          </td>
                          <td className="py-1.5 pr-2">
                            <div className="flex items-center gap-2 font-medium text-slate-800">
                              {fileIconBadge(entry.name, entry.is_dir)}
                              <span className="max-w-40 truncate">
                                {entry.name}
                              </span>
                            </div>
                          </td>
                          <td className="py-1.5 pr-2 text-[11px] text-slate-500">
                            {entry.is_dir ? "—" : formatBytes(entry.size)}
                          </td>
                          <td className="py-1.5 pr-2 text-[10px] text-slate-400">
                            {formatUnixDate(entry.modified_unix)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {/* Right Card: Detail File */}
        <aside className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-3">
          <div className="text-sm font-bold text-[#0F274A]">Detail File</div>
          {!inspected ? (
            <div className="mt-8 text-center text-xs text-slate-400">
              Klik file atau folder dari panel Lokal atau Remote untuk melihat
              informasinya.
            </div>
          ) : (
            <div className="mt-4 space-y-4 text-xs">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F4F7FB]">
                  {fileIconBadge(inspected.entry.name, inspected.entry.is_dir)}
                </div>
                <div className="min-w-0">
                  <div className="truncate font-bold text-[#0F274A]">
                    {inspected.entry.name}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {inspected.entry.is_dir ? "Folder" : "File"} (
                    {inspected.side === "local" ? "Lokal" : "Remote"})
                  </div>
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-100 pt-3">
                <div className="flex justify-between">
                  <span className="text-slate-500">Ukuran</span>
                  <span className="font-semibold text-slate-800">
                    {inspected.entry.is_dir
                      ? "—"
                      : formatBytes(inspected.entry.size)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Diubah</span>
                  <span className="text-slate-700">
                    {formatUnixDate(inspected.entry.modified_unix)}
                  </span>
                </div>
                <div>
                  <div className="text-slate-500">Lokasi</div>
                  <div className="mt-0.5 break-all rounded-lg bg-[#F8FAFD] p-2 font-mono text-[10px] text-slate-700">
                    {inspected.entry.path}
                  </div>
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-100 pt-3">
                <div className="font-bold text-[#0F274A]">Aksi</div>
                {!inspected.entry.is_dir && activeSession && (
                  <button
                    onClick={() =>
                      inspected.side === "local"
                        ? void handleSendSelectedToRemote()
                        : void handleFetchSelectedToLocal()
                    }
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#163A70] px-3 py-2 font-semibold text-white hover:bg-[#1e4b8f]"
                  >
                    {inspected.side === "local" ? (
                      <>
                        <ArrowRight className="h-3.5 w-3.5" /> Kirim ke Remote
                      </>
                    ) : (
                      <>
                        <ArrowLeft className="h-3.5 w-3.5" /> Ambil ke Lokal
                      </>
                    )}
                  </button>
                )}

                {inspected.side === "local" && (
                  <>
                    {!inspected.entry.is_dir && (
                      <button
                        onClick={() =>
                          void invoke("fs_open_local", {
                            path: inspected.entry.path,
                          })
                        }
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Buka File
                      </button>
                    )}
                    <button
                      onClick={() =>
                        void invoke("fs_reveal_local", {
                          path: inspected.entry.path,
                        })
                      }
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <FolderOpen className="h-3.5 w-3.5" /> Buka Lokasi
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Bottom Row: Antrian Transfer & Riwayat Transfer */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Antrian Transfer */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs xl:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-bold text-[#0F274A]">
              Antrian Transfer ({queue.length})
            </span>
            {queue.some(
              (q) =>
                q.status === "selesai" ||
                q.status === "gagal" ||
                q.status === "dibatalkan"
            ) && (
              <button
                onClick={onClearFinishedTransfers}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800"
              >
                <Trash2 className="h-3 w-3" /> Bersihkan Selesai
              </button>
            )}
          </div>

          {queue.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-5 text-center text-xs text-slate-400">
              Antrian transfer file kosong.
            </div>
          ) : (
            <div className="space-y-2.5">
              {queue.map((item) => {
                const pct =
                  item.totalBytes > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (item.transferredBytes / item.totalBytes) * 100
                        )
                      )
                    : 0;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200/80 bg-[#F8FAFD] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate font-bold text-[#0F274A]">
                          {item.fileName}
                        </div>
                        <div className="truncate text-[10px] text-slate-500">
                          {item.direction === "upload" ? "→ Ke" : "← Dari"}{" "}
                          {item.peerName} ·{" "}
                          {item.direction === "upload"
                            ? item.remotePath
                            : item.localPath}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-semibold text-slate-700">
                          {pct}%
                        </span>
                        {(item.status === "berjalan" ||
                          item.status === "jeda") && (
                          <>
                            <button
                              onClick={() => onTogglePauseTransfer(item.id)}
                              className="rounded-lg border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100"
                              title={
                                item.status === "jeda" ? "Lanjutkan" : "Jeda"
                              }
                            >
                              {item.status === "jeda" ? (
                                <Play className="h-3 w-3" />
                              ) : (
                                <Pause className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              onClick={() => onCancelTransfer(item.id)}
                              className="rounded-lg border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50"
                              title="Batalkan"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={`h-full rounded-full transition-all ${
                          item.status === "gagal"
                            ? "bg-rose-500"
                            : item.status === "selesai"
                            ? "bg-emerald-500"
                            : "bg-[#1D4ED8]"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="mt-1 flex justify-between text-[10px] text-slate-500">
                      <span>
                        {formatBytes(item.transferredBytes)} /{" "}
                        {formatBytes(item.totalBytes)}
                      </span>
                      <span>
                        {item.status === "berjalan"
                          ? `${formatBytes(item.speedBps)}/s`
                          : item.error || item.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Riwayat Transfer */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs xl:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-bold text-[#0F274A]">
              <History className="h-4 w-4 text-slate-500" />
              Riwayat Transfer ({identity.transfer_history.length})
            </span>
            {identity.transfer_history.length > 0 && (
              <button
                onClick={() => void onClearTransferHistory()}
                className="text-[11px] font-semibold text-rose-600 hover:underline"
              >
                Bersihkan Riwayat
              </button>
            )}
          </div>

          {identity.transfer_history.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] p-5 text-center text-xs text-slate-400">
              Belum ada log transfer file tersimpan.
            </div>
          ) : (
            <div className="max-h-48 space-y-2 overflow-y-auto">
              {identity.transfer_history.slice(0, 12).map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-[#F8FAFD] px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <CheckCircle2
                      className={`h-4 w-4 shrink-0 ${
                        log.status === "selesai"
                          ? "text-emerald-500"
                          : "text-rose-500"
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-[#0F274A]">
                        {log.file_name}
                      </div>
                      <div className="truncate text-[10px] text-slate-500">
                        {log.direction === "upload" ? "Terkirim ke" : "Diambil dari"}{" "}
                        {log.peer_name} · {formatBytes(log.size_bytes)} ·{" "}
                        {formatUnixDate(log.timestamp_unix)}
                      </div>
                    </div>
                  </div>
                  <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                    {log.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
