import {
  ArrowLeftRight,
  Crown,
  History,
  Home,
  Layers,
  MessageSquare,
  Monitor,
  Scissors,
  Settings,
  Users,
} from "lucide-react";
import type { FullSettings, NavTab } from "../lib/types";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  activeSessionCount: number;
  activeTransferCount: number;
  unreadChatCount: number;
  onlineLanCount: number;
  signalingConnected: boolean;
  localHubReady: boolean;
  settings: FullSettings;
}

export function Sidebar({
  activeTab,
  onSelectTab,
  activeSessionCount,
  activeTransferCount,
  unreadChatCount,
  onlineLanCount,
  signalingConnected,
  localHubReady,
  settings,
}: SidebarProps) {
  const navItems: {
    id: NavTab;
    label: string;
    icon: typeof Home;
    badge?: number;
  }[] = [
    { id: "home", label: "Beranda", icon: Home },
    {
      id: "remote",
      label: "Remote Desktop",
      icon: Monitor,
      badge: activeSessionCount > 0 ? activeSessionCount : undefined,
    },
    {
      id: "files",
      label: "Transfer File",
      icon: ArrowLeftRight,
      badge: activeTransferCount > 0 ? activeTransferCount : undefined,
    },
    {
      id: "chat",
      label: "Chat & Pesan",
      icon: MessageSquare,
      badge: unreadChatCount > 0 ? unreadChatCount : undefined,
    },
    { id: "snip", label: "Snip Tool", icon: Scissors },
    {
      id: "devices",
      label: "Perangkat Saya",
      icon: Layers,
      badge: onlineLanCount > 0 ? onlineLanCount : undefined,
    },
    { id: "contacts", label: "Kontak & Tim", icon: Users },
    { id: "sessions", label: "Riwayat Sesi", icon: History },
    { id: "settings", label: "Pengaturan", icon: Settings },
  ];

  const isServiceOnline = localHubReady || signalingConnected;

  return (
    <aside className="flex h-full w-16 shrink-0 flex-col justify-between border-r border-slate-200/80 bg-white/90 px-2 py-3 transition-[width,padding] duration-150 md:w-60 md:px-3.5 md:py-5">
      <div className="flex min-h-0 flex-1 flex-col">
        {/* VeloDesk Brand Block */}
        <div className="mb-3 shrink-0 px-1 md:mb-4 md:px-2">
          <div className="flex items-center justify-center gap-2.5 md:justify-start">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-white p-1.5 shadow-xs md:h-10 md:w-10">
              <img
                src="/velodesk-logo.png"
                alt="VeloDesk Logo"
                className="h-full w-full object-contain"
              />
            </div>
            <div className="hidden min-w-0 md:block">
              <div className="truncate text-[17px] font-bold tracking-tight text-[#0F274A]">
                VeloDesk
              </div>
              <div className="truncate text-[11px] font-medium text-slate-500">
                Remote Access Suite
              </div>
            </div>
          </div>

          <div className="mt-2.5 hidden items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200/80 md:inline-flex">
            <Crown className="h-3.5 w-3.5 text-amber-500" />
            <span className="truncate">
              {settings.account.role_label || "Professional"}
            </span>
          </div>
        </div>

        {/* Navigation Links (scrollable when window height is resized compact) */}
        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-0.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                title={item.label}
                className={`relative flex w-full items-center justify-center rounded-xl px-2 py-2.5 text-left text-[13px] font-medium transition-colors md:justify-between md:px-3 ${
                  active
                    ? "bg-[#163A70] text-white shadow-sm shadow-blue-950/15"
                    : "text-slate-600 hover:bg-[#EFF4FB] hover:text-[#0F274A]"
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      active ? "text-white" : "text-slate-500"
                    }`}
                  />
                  <span className="hidden truncate md:inline">{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold max-md:absolute max-md:top-1 max-md:right-1 max-md:px-1 max-md:py-0 max-md:text-[9px] md:ml-2 ${
                      active
                        ? "bg-white/20 text-white max-md:bg-blue-400"
                        : "bg-slate-100 text-slate-600 max-md:bg-[#163A70] max-md:text-white"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Service Status & Profile Card */}
      <div className="shrink-0 space-y-2 pt-2.5 md:space-y-2.5 md:pt-3">
        <div
          className="flex items-center justify-center gap-2.5 rounded-xl border border-slate-200/80 bg-[#F8FAFD] px-2 py-2 md:justify-start md:px-3"
          title={isServiceOnline ? "Layanan Aktif" : "Menyiapkan Layanan"}
        >
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            {isServiceOnline && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            )}
            <span
              className={`relative inline-flex h-2.5 w-2.5 rounded-full ${
                isServiceOnline ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
          </span>
          <div className="hidden min-w-0 md:block">
            <div className="truncate text-[12px] font-semibold text-slate-800">
              {isServiceOnline ? "Layanan Aktif" : "Menyiapkan Layanan"}
            </div>
            <div className="truncate text-[11px] text-slate-500">
              {signalingConnected
                ? "Internet Relay + LAN Siap"
                : localHubReady
                ? "LAN/VPN Siap (Relay Offline)"
                : "Offline"}
            </div>
          </div>
        </div>

        <button
          onClick={() => onSelectTab("settings")}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-white px-2 py-2 text-left transition-colors hover:border-slate-300 hover:bg-slate-50 md:justify-between md:px-2.5"
          title="Kelola profil operator & instansi"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#163A70] text-xs font-bold text-white">
              {(settings.account.operator_name || "A")
                .slice(0, 1)
                .toUpperCase()}
            </div>
            <div className="hidden min-w-0 md:block">
              <div className="truncate text-[12px] font-semibold text-slate-800">
                {settings.account.operator_name || "Administrator"}
              </div>
              <div className="truncate text-[10px] font-medium text-slate-500">
                {settings.account.organization_name || "VeloDesk Workspace"}
              </div>
            </div>
          </div>
          <span className="hidden text-xs text-slate-400 md:inline">›</span>
        </button>
      </div>
    </aside>
  );
}
