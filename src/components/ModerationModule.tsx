import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  UserX,
} from 'lucide-react';
import { unblockUserWithResetRating } from '../lib/moxiService';
import {
  formatRoleLabel,
  getTrustTier,
  type MoxiUser,
  type TrustTier,
} from '../types/moxi';

interface ModerationModuleProps {
  users: MoxiUser[];
  loading: boolean;
  onUserUpdated: (userId: string, patch: Partial<MoxiUser>) => void;
}

type RoleFilter = 'all' | 'conductor' | 'pasajero';
type TierFilter = 'all' | TrustTier;

export const ModerationModule: React.FC<ModerationModuleProps> = ({
  users,
  loading,
  onUserUpdated,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Focus on operational users (drivers & passengers)
  const operationalUsers = useMemo(
    () =>
      users.filter((u) => u.rol === 'conductor' || u.rol === 'pasajero'),
    [users]
  );

  const tierCounts = useMemo(() => {
    const counts: Record<TrustTier, number> = {
      confiable: 0,
      moderado: 0,
      precaucion: 0,
      bloqueado: 0,
    };
    operationalUsers.forEach((u) => {
      const meta = getTrustTier(u.calificacion, u.bloqueado);
      counts[meta.tier] += 1;
    });
    return counts;
  }, [operationalUsers]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return operationalUsers.filter((u) => {
      if (roleFilter !== 'all' && u.rol !== roleFilter) return false;
      const meta = getTrustTier(u.calificacion, u.bloqueado);
      if (tierFilter !== 'all' && meta.tier !== tierFilter) return false;

      if (!q) return true;
      return (
        u.nombre.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.telefono.toLowerCase().includes(q) ||
        u.vehiculo_placa.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q)
      );
    });
  }, [operationalUsers, roleFilter, tierFilter, searchQuery]);

  const handleUnblock = async (user: MoxiUser) => {
    setFeedback(null);
    setUnblockingId(user.id);
    try {
      await unblockUserWithResetRating(user.id);
      onUserUpdated(user.id, {
        bloqueado: false,
        calificacion: 2.0,
      });
      setFeedback({
        type: 'success',
        text: `${user.nombre} ha sido desbloqueado. Calificación reiniciada exactamente a 2.0 ★ (Precaución).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo desbloquear a ${user.nombre}: ${err.message}`
            : 'Error al desbloquear usuario.',
      });
    } finally {
      setUnblockingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-white">
          Moderación y Semáforo de Usuarios
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Control de confiabilidad para conductores y pasajeros según su
          calificación histórica y bloqueos automáticos.
        </p>
      </div>

      {/* Semáforo Summary Strip (Clickable Quick Filters) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() =>
            setTierFilter((prev) => (prev === 'confiable' ? 'all' : 'confiable'))
          }
          className={`rounded-xl border p-4 text-left transition cursor-pointer ${
            tierFilter === 'confiable'
              ? 'border-emerald-500/60 bg-emerald-500/10'
              : 'border-white/10 bg-[#151E32] hover:border-white/20'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-400">
              CONFIABLE
            </span>
            <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
              4.5 – 5.0 ★
            </span>
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-white tabular-nums">
            {tierCounts.confiable}
          </p>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Nivel verde · Operación óptima
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setTierFilter((prev) => (prev === 'moderado' ? 'all' : 'moderado'))
          }
          className={`rounded-xl border p-4 text-left transition cursor-pointer ${
            tierFilter === 'moderado'
              ? 'border-[#FACC15]/70 bg-[#FACC15]/10'
              : 'border-white/10 bg-[#151E32] hover:border-white/20'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[#FACC15]">
              MODERADO
            </span>
            <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
              3.5 – 4.4 ★
            </span>
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-white tabular-nums">
            {tierCounts.moderado}
          </p>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Nivel amarillo · Seguimiento estándar
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setTierFilter((prev) =>
              prev === 'precaucion' ? 'all' : 'precaucion'
            )
          }
          className={`rounded-xl border p-4 text-left transition cursor-pointer ${
            tierFilter === 'precaucion'
              ? 'border-orange-500/70 bg-orange-500/10'
              : 'border-white/10 bg-[#151E32] hover:border-white/20'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-orange-400">
              PRECAUCIÓN
            </span>
            <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
              1.5 – 3.4 ★
            </span>
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-white tabular-nums">
            {tierCounts.precaucion}
          </p>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Nivel rojo · Riesgo de bloqueo
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setTierFilter((prev) => (prev === 'bloqueado' ? 'all' : 'bloqueado'))
          }
          className={`rounded-xl border p-4 text-left transition cursor-pointer ${
            tierFilter === 'bloqueado'
              ? 'border-red-500/70 bg-red-500/10'
              : 'border-white/10 bg-[#151E32] hover:border-white/20'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-red-400">
              BLOQUEADOS
            </span>
            <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
              ≤ 1.4 ★
            </span>
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-white tabular-nums">
            {tierCounts.bloqueado}
          </p>
          <p className="mt-1 text-xs text-[#94A3B8]">
            Bloqueo automático por 1 estrella
          </p>
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/35 bg-red-500/10 text-red-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline opacity-75 hover:opacity-100 cursor-pointer"
          >
            Ocultar
          </button>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#151E32] p-4">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por nombre, correo, teléfono o placa..."
            className="w-full rounded-lg border border-white/10 bg-[#0B1120] py-2 pl-10 pr-4 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Role Segmented Filter */}
          <div className="flex items-center rounded-lg border border-white/10 bg-[#0B1120] p-1">
            {(
              [
                { id: 'all', label: 'Todos los roles' },
                { id: 'conductor', label: 'Conductores' },
                { id: 'pasajero', label: 'Pasajeros' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setRoleFilter(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                  roleFilter === tab.id
                    ? 'bg-[#FACC15] text-[#0B1120] font-semibold'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Traffic Light Select */}
          <select
            aria-label="Filtrar por estado del semáforo"
            value={tierFilter}
            onChange={(e) => setTierFilter(e.target.value as TierFilter)}
            className="rounded-lg border border-white/10 bg-[#0B1120] px-3 py-2 text-xs font-medium text-white outline-none focus:border-[#FACC15]"
          >
            <option value="all">Todos los niveles de semáforo</option>
            <option value="confiable">Verde · Confiable (4.5 – 5.0 ★)</option>
            <option value="moderado">Amarillo · Moderado (3.5 – 4.4 ★)</option>
            <option value="precaucion">Rojo · Precaución (1.5 – 3.4 ★)</option>
            <option value="bloqueado">Bloqueados (≤ 1.4 ★)</option>
          </select>
        </div>
      </div>

      {/* Users Table */}
      <div className="overflow-hidden rounded-xl border border-white/10 bg-[#151E32]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-white/10 bg-[#0E1629] text-xs font-semibold text-[#94A3B8]">
                <th className="px-5 py-3.5">Usuario</th>
                <th className="px-4 py-3.5">Rol</th>
                <th className="px-4 py-3.5 text-right">Calificación</th>
                <th className="px-4 py-3.5">Semáforo de Confiabilidad</th>
                <th className="px-4 py-3.5 text-right">Viajes</th>
                <th className="px-5 py-3.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {loading && users.length === 0 ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="px-5 py-4">
                      <div className="h-4 w-44 rounded bg-white/10" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-4 w-20 rounded bg-white/10" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="ml-auto h-4 w-12 rounded bg-white/10" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="h-4 w-32 rounded bg-white/10" />
                    </td>
                    <td className="px-4 py-4">
                      <div className="ml-auto h-4 w-10 rounded bg-white/10" />
                    </td>
                    <td className="px-5 py-4">
                      <div className="ml-auto h-8 w-28 rounded bg-white/10" />
                    </td>
                  </tr>
                ))
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-6 py-12 text-center text-sm text-[#94A3B8]"
                  >
                    No se encontraron usuarios con los filtros actuales.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const trust = getTrustTier(u.calificacion, u.bloqueado);
                  const isBlocked = trust.tier === 'bloqueado';
                  const isUpdating = unblockingId === u.id;

                  return (
                    <tr
                      key={u.id}
                      className={`transition-colors ${
                        isBlocked
                          ? 'bg-red-500/[0.04] hover:bg-red-500/[0.08]'
                          : 'hover:bg-white/[0.025]'
                      }`}
                    >
                      <td className="px-5 py-3.5">
                        <p className="font-semibold text-white">{u.nombre}</p>
                        <p className="mt-0.5 text-xs text-[#94A3B8]">
                          {u.email || 'Sin correo'} · {u.telefono}
                          {u.rol === 'conductor' && u.vehiculo_placa !== 'Sin placa'
                            ? ` · Placa ${u.vehiculo_placa}`
                            : ''}
                        </p>
                      </td>

                      <td className="px-4 py-3.5 text-xs font-medium text-[#CBD5E1]">
                        {formatRoleLabel(u.rol)}
                      </td>

                      <td className="px-4 py-3.5 text-right font-mono text-sm font-semibold text-white tabular-nums">
                        {u.calificacion.toFixed(1)} ★
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${trust.dotColor}`}
                          />
                          <div>
                            <p
                              className={`text-xs font-semibold ${trust.textColor}`}
                            >
                              {trust.label}{' '}
                              <span className="font-mono font-normal text-[#94A3B8]">
                                ({trust.rangeLabel})
                              </span>
                            </p>
                            {isBlocked && (
                              <p className="text-[11px] text-red-300/80">
                                Bloqueo automático por calificación mínima
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-right font-mono text-xs text-[#CBD5E1] tabular-nums">
                        {u.total_viajes}
                      </td>

                      <td className="px-5 py-3.5 text-right">
                        {isBlocked ? (
                          <button
                            type="button"
                            onClick={() => handleUnblock(u)}
                            disabled={isUpdating}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#FACC15] px-3.5 py-2 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-60 whitespace-nowrap cursor-pointer"
                          >
                            {isUpdating ? (
                              <>
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Desbloqueando...
                              </>
                            ) : (
                              <>
                                <Unlock className="h-3.5 w-3.5" />
                                Desbloquear usuario
                              </>
                            )}
                          </button>
                        ) : trust.tier === 'precaucion' ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-orange-400">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            Bajo observación
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs text-[#64748B]">
                            <ShieldCheck className="h-3.5 w-3.5 text-emerald-500/70" />
                            Cuenta activa
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredUsers.length > 0 && (
          <div className="flex items-center justify-between border-t border-white/10 bg-[#0E1629] px-5 py-3 text-xs text-[#94A3B8]">
            <span className="tabular-nums">
              Mostrando {filteredUsers.length} de {operationalUsers.length}{' '}
              usuarios
            </span>
            <span className="inline-flex items-center gap-1.5">
              <UserX className="h-3.5 w-3.5 text-red-400" />
              Al desbloquear, el sistema reinicia la calificación a exactamente
              2.0 ★ (Precaución).
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
