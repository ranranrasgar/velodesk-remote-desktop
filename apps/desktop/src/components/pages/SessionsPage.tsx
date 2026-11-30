import { useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  Calendar,
  Clock,
  FolderOpen,
  History,
  Monitor,
  PhoneOff,
  Play,
  Radio,
  Search,
  Trash2,
  User,
} from "lucide-react";
import type {
  HostIdentity,
  IncomingHostSession,
  OutgoingViewerSession,
} from "../../lib/types";
import { formatDuration, formatUnixDate } from "../../lib/format";

interface SessionsPageProps {
  identity: HostIdentity;
  outgoingSessions: OutgoingViewerSession[];
  incomingSessions: IncomingHostSession[];
  onSwitchToSession: (sessionId: string, mode: "remote" | "files") => void;
  onDisconnectOutgoing: (sessionId: string) => void;
  onDisconnectIncoming: (sessionId: string) => void;
  onReconnect: (deviceId: string, mode: "remote" | "files") => void;
  onDeleteSessionLog: (sessionId: string) => Promise<void>;
  onClearSessionHistory: () => Promise<void>;
}

const PAGE_SIZE = 8;

export function SessionsPage({
  identity,
  outgoingSessions,
  incomingSessions,
  onSwitchToSession,
  onDisconnectOutgoing,
  onDisconnectIncoming,
  onReconnect,
  onDeleteSessionLog,
  onClearSessionHistory,
}: SessionsPageProps) {
  const [subTab, setSubTab] = useState<
    "all" | "active" | "history" | "saved"
  >("all");
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<"7d" | "30d" | "all">("7d");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "aktif" | "selesai" | "ditolak"
  >("all");
  const [page, setPage] = useState(1);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Tick every second for live active duration clocks
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const savedIds = useMemo(
    () => new Set(identity.devices.map((d) => d.id)),
    [identity.devices]
  );

  // Merge live outgoing + live incoming sessions with persisted history
  const combinedRows = useMemo(() => {
    const liveOutgoingIds = new Set(
      outgoingSessions.filter((s) => s.status !== "closed").map((s) => s.sessionId)
    );
    const liveIncomingIds = new Set(
      incomingSessions.filter((s) => s.status === "active").map((s) => s.sessionId)
    );

    const activeLive = [
      ...outgoingSessions
        .filter((s) => s.status !== "closed")
        .map((s) => ({
          id: s.sessionId,
          deviceId: s.targetId,
          deviceName: s.hostName,
          peerIp: s.hostIp || "—",
          peerOs: s.hostPlatform,
          operator: identity.settings.account.operator_name || "admin",
          startedAtUnix: Math.floor(s.startedAt / 1000),
          durationSecs: Math.max(0, Math.floor((nowMs - s.startedAt) / 1000)),
          status: "aktif",
          liveKind: "outgoing" as const,
          mode: s.desiredTab,
        })),
      ...incomingSessions
        .filter((s) => s.status === "active")
        .map((s) => ({
          id: s.sessionId,
          deviceId: s.viewerId,
          deviceName: s.viewerName,
          peerIp: "Masuk (Host)",
          peerOs: "Desktop",
          operator: "viewer",
          startedAtUnix: Math.floor(s.startedAt / 1000),
          durationSecs: Math.max(0, Math.floor((nowMs - s.startedAt) / 1000)),
          status: "aktif",
          liveKind: "incoming" as const,
          mode: "remote" as const,
        })),
    ];

    const historical = identity.session_history
      .filter(
        (h) => !liveOutgoingIds.has(h.id) && !liveIncomingIds.has(h.id)
      )
      .map((h) => ({
        id: h.id,
        deviceId: h.device_id,
        deviceName: h.device_name,
        peerIp: h.peer_ip,
        peerOs: h.peer_os,
        operator: h.operator,
        startedAtUnix: h.started_at_unix,
        durationSecs: h.duration_secs,
        status: h.status,
        liveKind: null,
        mode: (h.mode === "file_transfer" ? "files" : "remote") as
          | "remote"
          | "files",
      }));

    return [...activeLive, ...historical];
  }, [
    outgoingSessions,
    incomingSessions,
    identity.session_history,
    identity.settings.account.operator_name,
    nowMs,
  ]);

  const kpi = useMemo(() => {
    const activeCount = combinedRows.filter((r) => r.status === "aktif").length;
    const totalCount = combinedRows.length;
    const cutoff7d = Math.floor(nowMs / 1000) - 7 * 86400;
    const last7dCount = combinedRows.filter(
      (r) => r.startedAtUnix >= cutoff7d
    ).length;
    const totalSecs = combinedRows.reduce((acc, r) => acc + r.durationSecs, 0);
    const hours = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    return {
      activeCount,
      totalCount,
      last7dCount,
      totalDurationLabel: `${hours}j ${mins}m`,
    };
  }, [combinedRows, nowMs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const nowSec = Math.floor(nowMs / 1000);
    const cutoff =
      dateRange === "7d"
        ? nowSec - 7 * 86400
        : dateRange === "30d"
        ? nowSec - 30 * 86400
        : 0;

    return combinedRows.filter((row) => {
      if (subTab === "active" && row.status !== "aktif") return false;
      if (subTab === "history" && row.status === "aktif") return false;
      if (subTab === "saved" && !savedIds.has(row.deviceId)) return false;
      if (row.startedAtUnix < cutoff) return false;
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      if (!q) return true;
      return (
        row.deviceName.toLowerCase().includes(q) ||
        row.deviceId.toLowerCase().includes(q) ||
        row.operator.toLowerCase().includes(q) ||
        row.id.toLowerCase().includes(q)
      );
    });
  }, [combinedRows, subTab, search, dateRange, statusFilter, savedIds, nowMs]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filtered.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE
  );

  return (
    <div className="space-y-4">
      {/* Sub-navigation Pills */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => {
              setSubTab("all");
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
              subTab === "all"
                ? "bg-[#163A70] text-white"
                : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            Semua Sesi
          </button>
          <button
            onClick={() => {
              setSubTab("active");
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
              subTab === "active"
                ? "bg-[#163A70] text-white"
                : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Sesi Aktif ({kpi.activeCount})
          </button>
          <button
            onClick={() => {
              setSubTab("history");
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
              subTab === "history"
                ? "bg-[#163A70] text-white"
                : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Riwayat Koneksi
          </button>
          <button
            onClick={() => {
              setSubTab("saved");
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors ${
              subTab === "saved"
                ? "bg-[#163A70] text-white"
                : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" />
            Sesi Tersimpan
          </button>
        </div>

        {identity.session_history.length > 0 && (
          <button
            onClick={() => void onClearSessionHistory()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Bersihkan Riwayat
          </button>
        )}
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 gap-3.5 xl:grid-cols-4">
        <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F4F7FB] text-[#163A70]">
            <Monitor className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-[#0F274A]">
              {kpi.activeCount}
            </div>
            <div className="text-xs text-slate-500">Sesi Aktif</div>
          </div>
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F4F7FB] text-[#163A70]">
            <History className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-[#0F274A]">
              {kpi.totalCount}
            </div>
            <div className="text-xs text-slate-500">Total Sesi</div>
          </div>
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F4F7FB] text-[#163A70]">
            <Calendar className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-[#0F274A]">
              {kpi.last7dCount}
            </div>
            <div className="text-xs text-slate-500">Sesi 7 Hari Terakhir</div>
          </div>
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#F4F7FB] text-[#163A70]">
            <Clock className="h-5 w-5" />
          </div>
          <div>
            <div className="text-2xl font-extrabold text-[#0F274A]">
              {kpi.totalDurationLabel}
            </div>
            <div className="text-xs text-slate-500">Total Durasi</div>
          </div>
        </div>
      </div>

      {/* Filters Row + Table Card */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
        <div className="mb-4 flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-60 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari perangkat, pengguna, atau ID sesi..."
              className="w-full rounded-xl border border-slate-200 bg-[#F8FAFD] py-2 pl-9 pr-3 text-xs focus:border-[#1D4ED8] focus:bg-white focus:outline-none"
            />
          </div>

          <select
            value={dateRange}
            onChange={(e) => {
              setDateRange(e.target.value as "7d" | "30d" | "all");
              setPage(1);
            }}
            className="rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="7d">7 Hari Terakhir</option>
            <option value="30d">30 Hari Terakhir</option>
            <option value="all">Semua Waktu</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(
                e.target.value as "all" | "aktif" | "selesai" | "ditolak"
              );
              setPage(1);
            }}
            className="rounded-xl border border-slate-200 bg-[#F8FAFD] px-3 py-2 text-xs font-medium text-slate-700"
          >
            <option value="all">Semua Status</option>
            <option value="aktif">Aktif</option>
            <option value="selesai">Selesai</option>
            <option value="ditolak">Ditolak</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          {pageRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-[#F8FAFD] py-12 text-center text-xs text-slate-400">
              Belum ada catatan sesi yang cocok dengan filter saat ini.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 pr-3">No</th>
                  <th className="py-2.5 pr-3">Perangkat</th>
                  <th className="py-2.5 pr-3">Pengguna</th>
                  <th className="py-2.5 pr-3">Mulai Koneksi</th>
                  <th className="py-2.5 pr-3">Durasi</th>
                  <th className="py-2.5 pr-3">Status</th>
                  <th className="py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pageRows.map((row, idx) => (
                  <tr key={row.id} className="hover:bg-[#F8FAFD]">
                    <td className="py-3 pr-3 font-medium text-slate-500">
                      {(safePage - 1) * PAGE_SIZE + idx + 1}
                    </td>
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-2.5">
                        <Monitor className="h-4 w-4 text-slate-500" />
                        <div>
                          <div className="font-bold text-[#0F274A]">
                            {row.deviceName}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {row.peerIp} · {row.peerOs}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 pr-3">
                      <span className="inline-flex items-center gap-1 text-slate-700">
                        <User className="h-3.5 w-3.5 text-slate-400" />
                        {row.operator}
                      </span>
                    </td>
                    <td className="py-3 pr-3 text-slate-600">
                      {formatUnixDate(row.startedAtUnix)}
                    </td>
                    <td className="py-3 pr-3 font-mono font-medium text-slate-700">
                      {formatDuration(row.durationSecs)}
                    </td>
                    <td className="py-3 pr-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          row.status === "aktif"
                            ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                            : row.status === "ditolak"
                            ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                            : "bg-slate-100 text-slate-700 ring-1 ring-slate-200"
                        }`}
                      >
                        ●{" "}
                        {row.status === "aktif"
                          ? "Aktif"
                          : row.status === "ditolak"
                          ? "Ditolak"
                          : "Selesai"}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {row.liveKind === "outgoing" ? (
                          <>
                            <button
                              onClick={() =>
                                onSwitchToSession(row.id, "remote")
                              }
                              className="rounded-lg bg-[#163A70] p-1.5 text-white hover:bg-[#1e4b8f]"
                              title="Buka Kontrol Layar"
                            >
                              <Monitor className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => onSwitchToSession(row.id, "files")}
                              className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100"
                              title="Buka Transfer File"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => onDisconnectOutgoing(row.id)}
                              className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100"
                              title="Putuskan Sesi"
                            >
                              <PhoneOff className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : row.liveKind === "incoming" ? (
                          <button
                            onClick={() => onDisconnectIncoming(row.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <PhoneOff className="h-3 w-3" /> Putuskan Host
                          </button>
                        ) : (
                          <>
                            <button
                              onClick={() =>
                                onReconnect(row.deviceId, "remote")
                              }
                              className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100"
                              title="Hubungkan Lagi (Remote)"
                            >
                              <Play className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => onReconnect(row.deviceId, "files")}
                              className="rounded-lg border border-slate-200 p-1.5 text-slate-700 hover:bg-slate-100"
                              title="Transfer File"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => void onDeleteSessionLog(row.id)}
                              className="rounded-lg border border-slate-200 p-1.5 text-rose-600 hover:bg-rose-50"
                              title="Hapus Log"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Footer */}
        <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500">
          <span>
            Menampilkan {pageRows.length} dari {filtered.length} sesi
          </span>
          <div className="flex items-center gap-1">
            <button
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
            >
              ‹
            </button>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                onClick={() => setPage(n)}
                className={`rounded-lg px-2.5 py-1 font-semibold ${
                  n === safePage
                    ? "bg-[#163A70] text-white"
                    : "border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                {n}
              </button>
            ))}
            <button
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
            >
              ›
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
