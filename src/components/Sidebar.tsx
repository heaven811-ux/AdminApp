import React from 'react';
import {
  LayoutDashboard,
  TrafficCone,
  FileCheck2,
  Megaphone,
  ShieldCheck,
  LogOut,
  Loader2,
} from 'lucide-react';
import { formatRoleLabel, type ModuleId, type MoxiUser } from '../types/moxi';

interface SidebarProps {
  currentUser: MoxiUser;
  activeModule: ModuleId;
  onSelectModule: (module: ModuleId) => void;
  onSignOut: () => void;
  signingOut: boolean;
  pendingApprovalsCount: number;
  blockedUsersCount: number;
}

interface NavItem {
  id: ModuleId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  adminOnly?: boolean;
  count?: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentUser,
  activeModule,
  onSelectModule,
  onSignOut,
  signingOut,
  pendingApprovalsCount,
  blockedUsersCount,
}) => {
  const navItems: NavItem[] = [
    {
      id: 'overview',
      label: 'Panel General y Mapa',
      icon: LayoutDashboard,
    },
    {
      id: 'moderation',
      label: 'Moderación y Semáforo',
      icon: TrafficCone,
      count: blockedUsersCount > 0 ? blockedUsersCount : undefined,
    },
    {
      id: 'approvals',
      label: 'Aprobación de Conductores',
      icon: FileCheck2,
      count: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
    },
    {
      id: 'messaging',
      label: 'Centro de Mensajes',
      icon: Megaphone,
    },
    {
      id: 'team',
      label: 'Gestión de Equipo',
      icon: ShieldCheck,
      adminOnly: true,
    },
  ];

  const visibleItems = navItems.filter(
    (item) => !item.adminOnly || currentUser.rol === 'admin'
  );

  return (
    <aside className="flex h-screen w-[272px] shrink-0 flex-col justify-between border-r border-white/10 bg-[#0E1629] px-4 py-6 select-none">
      <div className="space-y-8">
        {/* Brand Wordmark */}
        <div className="flex items-center gap-3 px-2">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FACC15] text-[#0B1120]">
            <svg
              viewBox="0 0 24 24"
              className="h-5 w-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 17V7l8 6 8-6v10" />
            </svg>
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold tracking-tight text-white truncate">
              Moxi
            </h1>
            <p className="text-xs text-[#94A3B8] truncate">
              Centro de Control
            </p>
          </div>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Navegación principal" className="space-y-1.5">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectModule(item.id)}
                className={`group flex w-full items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#FACC15] text-[#0B1120] font-semibold'
                    : 'text-[#CBD5E1] hover:bg-[#151E32] hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive
                        ? 'text-[#0B1120]'
                        : 'text-[#94A3B8] group-hover:text-white'
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span
                    className={`font-mono text-xs tabular-nums shrink-0 ${
                      isActive ? 'text-[#0B1120]/85 font-semibold' : 'text-[#FACC15]'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Operator Footer */}
      <div className="space-y-3 border-t border-white/10 pt-5">
        <div className="px-2 space-y-1">
          <p className="text-sm font-semibold text-white truncate">
            {currentUser.nombre}
          </p>
          <div className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
            <span className="text-[#FACC15] font-medium">
              {formatRoleLabel(currentUser.rol)}
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{currentUser.email}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onSignOut}
          disabled={signingOut}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#151E32] px-4 py-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300 disabled:opacity-50 cursor-pointer whitespace-nowrap"
        >
          {signingOut ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Cerrando sesión...
            </>
          ) : (
            <>
              <LogOut className="h-3.5 w-3.5" />
              Cerrar sesión
            </>
          )}
        </button>

        <p className="text-center font-mono text-[11px] font-medium text-[#94A3B8]">
          Versión v2.1 - MultiVehículo
        </p>
      </div>
    </aside>
  );
};
