import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  Loader2,
  Pencil,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import {
  extractKycStoragePath,
  isProtectedSuperAdminAccount,
  resolveKycPhotoUrl,
  saveUserAndDocsChanges,
  setUserVerificationStatus,
  unblockUserWithResetRating,
} from '../lib/moxiService';
import {
  PRESET_REJECTION_REASONS,
  UserDocumentsGallery,
  buildUserGalleryCards,
} from './UserDocumentsGallery';
import { UserDetailEditor } from './UserDetailEditor';
import {
  formatRoleLabel,
  getTrustTier,
  isTeamRole,
  isUserDriverCandidate,
  type MoxiUser,
  type TrustTier,
  type UserDetailsUpdatePayload,
  type VerificationStatus,
} from '../types/moxi';

interface ModerationModuleProps {
  users: MoxiUser[];
  currentUser?: MoxiUser | null;
  loading: boolean;
  onUserUpdated: (userId: string, patch: Partial<MoxiUser>) => void;
}

type RoleFilter = 'all' | 'conductor' | 'pasajero' | 'equipo';
type TierFilter = 'all' | TrustTier;

export const ModerationModule: React.FC<ModerationModuleProps> = ({
  users,
  currentUser = null,
  loading,
  onUserUpdated,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [editModeOpen, setEditModeOpen] = useState(false);
  const [savingEdits, setSavingEdits] = useState(false);
  const [detailActionLoading, setDetailActionLoading] = useState<
    'approve' | 'pending_allow' | 'pending_block' | 'reject' | null
  >(null);
  const [rejectComposerOpen, setRejectComposerOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || null,
    [users, selectedUserId]
  );

  const [resolvedHeaderAvatar, setResolvedHeaderAvatar] = useState<string | null>(null);
  const rawHeaderAvatar = selectedUser?.avatar_url || selectedUser?.selfie_url || '';

  useEffect(() => {
    let active = true;
    if (!selectedUser || !rawHeaderAvatar) {
      setResolvedHeaderAvatar(null);
      return;
    }
    if (!extractKycStoragePath(rawHeaderAvatar) || /^data:image\//i.test(rawHeaderAvatar)) {
      setResolvedHeaderAvatar(rawHeaderAvatar);
      return;
    }
    setResolvedHeaderAvatar(rawHeaderAvatar);
    void resolveKycPhotoUrl(rawHeaderAvatar).then((res) => {
      if (active && res.url) {
        setResolvedHeaderAvatar(res.url);
      }
    });
    return () => {
      active = false;
    };
  }, [selectedUser?.id, rawHeaderAvatar]);

  // Include ALL users returned from Supabase usuarios (never hide rows by default)
  const tierCounts = useMemo(() => {
    const counts: Record<TrustTier, number> = {
      confiable: 0,
      moderado: 0,
      precaucion: 0,
      bloqueado: 0,
    };
    users.forEach((u) => {
      const meta = getTrustTier(u.calificacion, u.bloqueado);
      counts[meta.tier] += 1;
    });
    return counts;
  }, [users]);

  const driverCandidatesCount = useMemo(
    () => users.filter(isUserDriverCandidate).length,
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter === 'equipo') {
        if (!isTeamRole(u.rol)) return false;
      } else if (roleFilter === 'conductor') {
        if (!isUserDriverCandidate(u)) return false;
      } else if (roleFilter !== 'all' && u.rol !== roleFilter) {
        return false;
      }

      const meta = getTrustTier(u.calificacion, u.bloqueado);
      if (tierFilter !== 'all' && meta.tier !== tierFilter) return false;

      if (!q) return true;
      return (
        u.nombre.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.telefono.toLowerCase().includes(q) ||
        u.vehiculo_placa.toLowerCase().includes(q) ||
        u.rol.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q)
      );
    });
  }, [users, roleFilter, tierFilter, searchQuery]);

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

  const handleSetUserStatus = async (
    user: MoxiUser,
    nextStatus: VerificationStatus,
    loadingKey: 'approve' | 'pending_allow' | 'pending_block',
    statusLabel: string
  ) => {
    setFeedback(null);
    setDetailActionLoading(loadingKey);
    try {
      const { patch, updatedTables } = await setUserVerificationStatus(
        user.id,
        nextStatus,
        { user }
      );
      onUserUpdated(user.id, patch);
      setRejectComposerOpen(false);
      setFeedback({
        type: 'success',
        text:
          updatedTables.length > 0
            ? `${user.nombre} quedó marcado como ${statusLabel} (${updatedTables.join(' y ')}).`
            : `${user.nombre} quedó marcado como ${statusLabel}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo actualizar el estado de ${user.nombre}: ${err.message}`
            : 'Error al actualizar estado.',
      });
    } finally {
      setDetailActionLoading(null);
    }
  };

  const handleApproveUser = async (user: MoxiUser) => {
    await handleSetUserStatus(user, 'aprobado', 'approve', 'Aprobado completo');
  };

  const handleRejectUser = async (user: MoxiUser, reason: string) => {
    if (!reason.trim()) {
      setFeedback({
        type: 'error',
        text: 'Escribe o selecciona un motivo antes de rechazar.',
      });
      return;
    }

    setFeedback(null);
    setDetailActionLoading('reject');
    try {
      const { patch } = await setUserVerificationStatus(user.id, 'rechazado', {
        reason: reason.trim(),
        user,
      });
      onUserUpdated(user.id, patch);
      setRejectComposerOpen(false);
      setRejectionReason('');
      setFeedback({
        type: 'success',
        text: `Verificación de ${user.nombre} rechazada con motivo registrado.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo rechazar a ${user.nombre}: ${err.message}`
            : 'Error al registrar rechazo.',
      });
    } finally {
      setDetailActionLoading(null);
    }
  };

  const handleSaveEdits = async (
    user: MoxiUser,
    payload: UserDetailsUpdatePayload
  ) => {
    setFeedback(null);
    setSavingEdits(true);
    try {
      const { updatedUser, updatedTables } = await saveUserAndDocsChanges(
        user,
        payload,
        { actor: currentUser }
      );
      onUserUpdated(user.id, updatedUser);
      setEditModeOpen(false);
      setFeedback({
        type: 'success',
        text:
          updatedTables.length > 0
            ? `Cambios de ${updatedUser.nombre} guardados en ${updatedTables.join(' y ')}.`
            : `Vista actualizada para ${updatedUser.nombre} (no se detectaron columnas editables coincidentes en Supabase).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudieron guardar los cambios: ${err.message}`
            : 'Error al guardar cambios.',
      });
    } finally {
      setSavingEdits(false);
    }
  };

  const openUserDetail = (userId: string) => {
    setSelectedUserId(userId);
    setRejectComposerOpen(false);
    setEditModeOpen(false);
    setRejectionReason('');
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-white">
          Moderación y Semáforo de Usuarios
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Todos los registros de{' '}
          <span className="font-mono text-[#CBD5E1]">usuarios</span> cruzados
          con{' '}
          <span className="font-mono text-[#CBD5E1]">vehiculos_documentos</span>
          : semáforo de confiabilidad, galería de documentos, edición y
          desbloqueo.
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
                { id: 'all', label: `Todos (${users.length})` },
                { id: 'conductor', label: `Conductores (${driverCandidatesCount})` },
                { id: 'pasajero', label: 'Pasajeros' },
                { id: 'equipo', label: 'Equipo' },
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
                <th className="px-4 py-3.5 text-right">Fotos / Docs</th>
                <th className="px-4 py-3.5 text-right">Viajes</th>
                <th className="px-5 py-3.5 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {loading && users.length === 0 ? (
                Array.from({ length: 4 }).map((_, idx) => (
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
                    colSpan={7}
                    className="px-6 py-12 text-center text-sm text-[#94A3B8]"
                  >
                    {users.length === 0
                      ? 'La consulta a la tabla "usuarios" devolvió 0 registros. Verifica en Supabase que existan políticas RLS de SELECT para tu sesión autenticada.'
                      : 'No se encontraron usuarios con los filtros actuales.'}
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const trust = getTrustTier(u.calificacion, u.bloqueado);
                  const isBlocked = trust.tier === 'bloqueado';
                  const isUpdating = unblockingId === u.id;
                  const photoCount = buildUserGalleryCards(u, false).length;

                  return (
                    <tr
                      key={u.id}
                      onClick={() => openUserDetail(u.id)}
                      className={`cursor-pointer transition-colors ${
                        isBlocked
                          ? 'bg-red-500/[0.04] hover:bg-red-500/[0.08]'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          {u.avatar_url || u.selfie_url ? (
                            <img
                              src={u.avatar_url || u.selfie_url || ''}
                              alt={u.nombre}
                              referrerPolicy="no-referrer"
                              className="h-9 w-9 shrink-0 rounded-lg border border-white/10 object-cover bg-[#0B1120]"
                            />
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#0B1120] text-xs font-bold text-[#94A3B8]">
                              {u.nombre.slice(0, 2).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-semibold text-white truncate">
                              {u.nombre}
                            </p>
                            <p className="mt-0.5 text-xs text-[#94A3B8] truncate">
                              {u.email || 'Sin correo'} · {u.telefono}
                              {isUserDriverCandidate(u) &&
                              u.vehiculo_placa !== 'Sin placa'
                                ? ` · Placa ${u.vehiculo_placa}`
                                : ''}
                            </p>
                          </div>
                        </div>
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
                        <span className="inline-flex items-center gap-1">
                          <Camera className="h-3.5 w-3.5 text-[#FACC15]" />
                          {photoCount}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 text-right font-mono text-xs text-[#CBD5E1] tabular-nums">
                        {u.total_viajes}
                      </td>

                      <td
                        className="px-5 py-3.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openUserDetail(u.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0B1120] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#FACC15]/50 hover:text-[#FACC15] whitespace-nowrap cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Ver expediente
                          </button>

                          {isBlocked ? (
                            <button
                              type="button"
                              onClick={() => void handleUnblock(u)}
                              disabled={isUpdating}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FACC15] px-3 py-1.5 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-60 whitespace-nowrap cursor-pointer"
                            >
                              {isUpdating ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  Desbloqueando...
                                </>
                              ) : (
                                <>
                                  <Unlock className="h-3.5 w-3.5" />
                                  Desbloquear
                                </>
                              )}
                            </button>
                          ) : trust.tier === 'precaucion' ? (
                            <span className="inline-flex items-center gap-1 text-xs text-orange-400">
                              <ShieldAlert className="h-3.5 w-3.5" />
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-500/70">
                              <ShieldCheck className="h-3.5 w-3.5" />
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {filteredUsers.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#0E1629] px-5 py-3 text-xs text-[#94A3B8]">
            <span className="tabular-nums">
              Mostrando {filteredUsers.length} de {users.length} usuarios en{' '}
              <span className="font-mono text-[#CBD5E1]">usuarios</span> · Haz
              clic en cualquier fila para ver, editar o aprobar su expediente
            </span>
            <span className="inline-flex items-center gap-1.5">
              <UserX className="h-3.5 w-3.5 text-red-400" />
              Al desbloquear, el sistema reinicia la calificación a exactamente
              2.0 ★ (Precaución).
            </span>
          </div>
        )}
      </div>

      {/* User Detail Modal with Full Photo/Document Gallery, Editor & Approve/Reject/Unblock */}
      {selectedUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Expediente de ${selectedUser.nombre}`}
          className="fixed inset-0 z-40 flex items-center justify-center bg-[#0B1120]/85 p-4 backdrop-blur-sm"
        >
          <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#151E32] shadow-2xl">
            {/* Modal Header */}
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 bg-[#0E1629] px-6 py-5">
              <div className="flex items-start gap-4">
                {resolvedHeaderAvatar || selectedUser.avatar_url || selectedUser.selfie_url ? (
                  <img
                    src={
                      resolvedHeaderAvatar ||
                      selectedUser.avatar_url ||
                      selectedUser.selfie_url ||
                      ''
                    }
                    alt={selectedUser.nombre}
                    referrerPolicy="no-referrer"
                    className="h-14 w-14 shrink-0 rounded-xl border border-white/15 object-cover bg-[#0B1120]"
                  />
                ) : (
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-[#0B1120] text-base font-bold text-[#FACC15]">
                    {selectedUser.nombre.slice(0, 2).toUpperCase()}
                  </div>
                )}

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h3 className="text-xl font-bold text-white">
                      {selectedUser.nombre}
                    </h3>
                    <span className="text-xs font-semibold text-[#FACC15]">
                      · {formatRoleLabel(selectedUser.rol)}
                    </span>
                    <span
                      className={`text-xs font-semibold ${
                        getTrustTier(
                          selectedUser.calificacion,
                          selectedUser.bloqueado
                        ).textColor
                      }`}
                    >
                      · {selectedUser.calificacion.toFixed(1)} ★ (
                      {
                        getTrustTier(
                          selectedUser.calificacion,
                          selectedUser.bloqueado
                        ).label
                      }
                      )
                    </span>
                  </div>

                  <p className="text-xs text-[#94A3B8]">
                    {selectedUser.email || 'Sin correo'} ·{' '}
                    {selectedUser.telefono}
                    {isUserDriverCandidate(selectedUser) &&
                    (selectedUser.vehiculo_marca ||
                      selectedUser.vehiculo_placa !== 'Sin placa')
                      ? ` · ${selectedUser.vehiculo_marca || 'Vehículo'} ${
                          selectedUser.vehiculo_modelo
                        } · Placa ${selectedUser.vehiculo_placa}`
                      : ''}
                  </p>

                  <p className="text-xs text-[#94A3B8]">
                    Estado:{' '}
                    <span className="font-semibold text-white">
                      {selectedUser.estado_verificacion}
                    </span>
                    {selectedUser.has_vehiculo_doc
                      ? ' · Vinculado a vehiculos_documentos'
                      : ' · Solo tabla usuarios'}
                    {selectedUser.motivo_rechazo
                      ? ` · Motivo: ${selectedUser.motivo_rechazo}`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditModeOpen((prev) => !prev);
                    setRejectComposerOpen(false);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition cursor-pointer ${
                    editModeOpen
                      ? 'border-[#FACC15] bg-[#FACC15]/15 text-[#FACC15]'
                      : 'border-white/15 bg-[#151E32] text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-white'
                  }`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Editar datos
                </button>

                {(selectedUser.bloqueado || selectedUser.calificacion <= 1.4) && (
                  <button
                    type="button"
                    onClick={() => void handleUnblock(selectedUser)}
                    disabled={unblockingId === selectedUser.id}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#FACC15]/40 bg-[#FACC15]/10 px-3.5 py-2 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/20 disabled:opacity-50 cursor-pointer"
                  >
                    {unblockingId === selectedUser.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unlock className="h-3.5 w-3.5" />
                    )}
                    Desbloquear (2.0 ★)
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setRejectComposerOpen((prev) => !prev);
                    setEditModeOpen(false);
                  }}
                  disabled={detailActionLoading !== null}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-50 cursor-pointer"
                >
                  <XCircle className="h-4 w-4" />
                  Rechazar
                </button>

                <button
                  type="button"
                  onClick={() => void handleApproveUser(selectedUser)}
                  disabled={detailActionLoading !== null}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer ${
                    selectedUser.estado_verificacion === 'aprobado'
                      ? 'bg-emerald-500 text-[#0B1120]'
                      : 'border border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  }`}
                >
                  {detailActionLoading === 'approve' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Aprobado completo
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void handleSetUserStatus(
                      selectedUser,
                      'pendiente_con_permiso',
                      'pending_allow',
                      'Pendiente CON permiso para trabajar'
                    )
                  }
                  disabled={detailActionLoading !== null}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer ${
                    selectedUser.estado_verificacion === 'pendiente_con_permiso'
                      ? 'bg-[#FACC15] text-[#0B1120]'
                      : 'border border-[#FACC15]/45 bg-[#FACC15]/12 text-[#FACC15] hover:bg-[#FACC15]/22'
                  }`}
                >
                  {detailActionLoading === 'pending_allow' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Clock className="h-3.5 w-3.5" />
                  )}
                  Pendiente CON permiso
                </button>

                <button
                  type="button"
                  onClick={() =>
                    void handleSetUserStatus(
                      selectedUser,
                      'pendiente_sin_permiso',
                      'pending_block',
                      'Pendiente SIN permiso para trabajar'
                    )
                  }
                  disabled={detailActionLoading !== null}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:opacity-50 cursor-pointer ${
                    selectedUser.estado_verificacion === 'pendiente_sin_permiso'
                      ? 'bg-orange-500 text-[#0B1120]'
                      : 'border border-orange-500/45 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25'
                  }`}
                >
                  {detailActionLoading === 'pending_block' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5" />
                  )}
                  Pendiente SIN permiso
                </button>

                <button
                  type="button"
                  aria-label="Cerrar expediente"
                  onClick={() => setSelectedUserId(null)}
                  className="rounded-xl border border-white/10 bg-[#151E32] p-2 text-[#94A3B8] transition hover:border-white/25 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {isProtectedSuperAdminAccount(selectedUser) && (
                <div className="flex items-center gap-2 rounded-lg border border-[#FACC15]/35 bg-[#FACC15]/10 px-3.5 py-2 text-xs text-[#FDE047]">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[#FACC15]" />
                  <span>
                    <strong>Cuenta Principal Blindada (SUPER_ADMIN):</strong>{' '}
                    protegida contra eliminación, bloqueo externo y cambio de
                    rol; sí puedes actualizar el estado operativo de conductor y
                    limpiar la nota de revisión.
                  </span>
                </div>
              )}

              {editModeOpen && (
                <UserDetailEditor
                  user={selectedUser}
                  currentUser={currentUser}
                  saving={savingEdits}
                  onSave={(payload) => handleSaveEdits(selectedUser, payload)}
                  onCancel={() => setEditModeOpen(false)}
                />
              )}

              {rejectComposerOpen && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRejectUser(selectedUser, rejectionReason);
                  }}
                  className="space-y-3 rounded-xl border border-red-500/35 bg-[#0B1120] p-4"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-red-300">
                      Especificar motivo de rechazo
                    </h4>
                    <button
                      type="button"
                      onClick={() => setRejectComposerOpen(false)}
                      className="text-xs text-[#94A3B8] hover:text-white cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {PRESET_REJECTION_REASONS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setRejectionReason(preset)}
                        className="rounded-lg border border-white/10 bg-[#151E32] px-3 py-1.5 text-xs text-[#CBD5E1] transition hover:border-red-400/50 hover:text-white cursor-pointer"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="text"
                      required
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                      placeholder="Describe el motivo de rechazo..."
                      className="flex-1 min-w-[260px] rounded-lg border border-white/10 bg-[#151E32] px-3.5 py-2 text-sm text-white placeholder-[#64748B] outline-none focus:border-red-400"
                    />
                    <button
                      type="submit"
                      disabled={detailActionLoading === 'reject'}
                      className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-60 cursor-pointer"
                    >
                      {detailActionLoading === 'reject' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Rechazando...
                        </>
                      ) : (
                        'Confirmar rechazo'
                      )}
                    </button>
                  </div>
                </form>
              )}

              <div>
                <h4 className="mb-3 text-sm font-semibold text-white">
                  Galería completa de fotografías y documentos
                </h4>
                <UserDocumentsGallery
                  user={selectedUser}
                  mode={
                    isUserDriverCandidate(selectedUser)
                      ? 'conductor'
                      : 'pasajero'
                  }
                  showMissingDriverSlots={true}
                  onApprove={() => handleApproveUser(selectedUser)}
                  onRejectWithReason={(reason) =>
                    handleRejectUser(selectedUser, reason)
                  }
                  onUserPatched={onUserUpdated}
                  actionLoading={
                    detailActionLoading === 'approve' ||
                    detailActionLoading === 'reject'
                      ? detailActionLoading
                      : null
                  }
                  columnsClassName="grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
