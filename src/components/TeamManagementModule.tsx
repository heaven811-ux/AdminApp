import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  UserMinus,
} from 'lucide-react';
import {
  isProtectedSuperAdminAccount,
  sendTeamPasswordResetEmail,
  updateTeamMemberRole,
} from '../lib/moxiService';
import {
  formatRoleLabel,
  isTeamRole,
  type MoxiUser,
  type TeamRole,
  type UserRole,
} from '../types/moxi';

interface TeamManagementModuleProps {
  currentUser: MoxiUser;
  users: MoxiUser[];
  loading: boolean;
  onUserRoleUpdated: (userId: string, newRole: UserRole) => void;
}

export const TeamManagementModule: React.FC<TeamManagementModuleProps> = ({
  currentUser,
  users,
  loading,
  onUserRoleUpdated,
}) => {
  const [searchCandidate, setSearchCandidate] = useState('');
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>('');
  const [assignRole, setAssignRole] = useState<'coordinador' | 'moderador'>(
    'coordinador'
  );
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  if (currentUser.rol !== 'admin') {
    return (
      <div className="flex h-[60vh] flex-col items-center justify-center rounded-xl border border-red-500/30 bg-[#151E32] p-8 text-center">
        <ShieldAlert className="h-10 w-10 text-red-400" />
        <h2 className="mt-4 text-xl font-bold text-white">
          Acceso exclusivo para Administradores
        </h2>
        <p className="mt-2 max-w-md text-sm text-[#94A3B8]">
          Solo los usuarios con rol Administrador pueden asignar o revocar
          permisos de coordinador o moderador.
        </p>
      </div>
    );
  }

  const teamMembers = useMemo(
    () => users.filter((u) => isTeamRole(u.rol)),
    [users]
  );

  const nonTeamCandidates = useMemo(() => {
    const q = searchCandidate.trim().toLowerCase();
    const list = users.filter((u) => !isTeamRole(u.rol));
    if (!q) return list.slice(0, 20);
    return list
      .filter(
        (u) =>
          u.nombre.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.telefono.toLowerCase().includes(q)
      )
      .slice(0, 20);
  }, [users, searchCandidate]);

  const handleRoleChange = async (user: MoxiUser, targetRole: UserRole) => {
    if (isProtectedSuperAdminAccount(user) && targetRole !== 'admin') {
      setFeedback({
        type: 'error',
        text: 'Cuenta Principal Blindada (SUPER_ADMIN): no se puede quitar el rol de Administrador.',
      });
      return;
    }
    if (user.id === currentUser.id) {
      setFeedback({
        type: 'error',
        text: 'No puedes modificar ni revocar tu propio rol de Administrador en esta sesión.',
      });
      return;
    }

    setFeedback(null);
    setUpdatingId(user.id);
    try {
      await updateTeamMemberRole(user.id, targetRole);
      onUserRoleUpdated(user.id, targetRole);
      setFeedback({
        type: 'success',
        text:
          targetRole === 'pasajero'
            ? `Se revocaron los permisos de equipo de ${user.nombre}.`
            : `Rol de ${user.nombre} actualizado a ${formatRoleLabel(targetRole)}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo actualizar el rol: ${err.message}`
            : 'Error al actualizar permisos.',
      });
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSendPasswordReset = async (member: MoxiUser) => {
    if (!member.email) {
      setFeedback({
        type: 'error',
        text: `${member.nombre} no tiene un correo electrónico registrado para enviar el enlace de contraseña.`,
      });
      return;
    }

    setFeedback(null);
    setResettingId(member.id);
    try {
      await sendTeamPasswordResetEmail(member.email);
      setFeedback({
        type: 'success',
        text: `Se envió un correo de creación/restablecimiento de contraseña a ${member.email}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo enviar el correo a ${member.email}: ${err.message}`
            : 'Error al enviar el correo de contraseña.',
      });
    } finally {
      setResettingId(null);
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = nonTeamCandidates.find(
      (u) => u.id === selectedCandidateId
    );
    if (!candidate) {
      setFeedback({
        type: 'error',
        text: 'Selecciona un usuario registrado de la lista para asignarle permisos.',
      });
      return;
    }

    await handleRoleChange(candidate, assignRole);
    setSelectedCandidateId('');
    setSearchCandidate('');
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-white">
          Gestión de Equipo y Roles
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Administración de permisos operativos para Coordinadores y
          Moderadores del Centro de Control Moxi.
        </p>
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

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.3fr_0.7fr] items-start">
        {/* Current Team Table */}
        <div className="overflow-hidden rounded-xl border border-white/10 bg-[#151E32]">
          <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
            <div>
              <h3 className="text-base font-semibold text-white">
                Miembros del Equipo Autorizado
              </h3>
              <p className="text-xs text-[#94A3B8]">
                {teamMembers.length} integrantes con acceso al panel ·{' '}
                {users.length} usuarios registrados en total
              </p>
            </div>
            <ShieldCheck className="h-5 w-5 text-[#FACC15]" />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/10 bg-[#0E1629] text-xs font-semibold text-[#94A3B8]">
                  <th className="px-5 py-3.5">Integrante</th>
                  <th className="px-4 py-3.5">Rol actual</th>
                  <th className="px-5 py-3.5 text-right">
                    Acciones y permisos
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {loading && teamMembers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={3}
                      className="px-5 py-8 text-center text-xs text-[#94A3B8]"
                    >
                      Cargando equipo...
                    </td>
                  </tr>
                ) : teamMembers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={3}
                      className="px-5 py-8 text-center text-xs text-[#94A3B8]"
                    >
                      No se encontraron miembros con roles administrativos.
                    </td>
                  </tr>
                ) : (
                  teamMembers.map((member) => {
                    const isSelf = member.id === currentUser.id;
                    const isSuperAdmin = isProtectedSuperAdminAccount(member);
                    const isUpdating = updatingId === member.id;
                    const isResetting = resettingId === member.id;
                    const roleColor =
                      member.rol === 'admin'
                        ? 'text-[#FACC15]'
                        : member.rol === 'coordinador'
                        ? 'text-sky-400'
                        : 'text-emerald-400';

                    return (
                      <tr
                        key={member.id}
                        className="hover:bg-white/[0.025] transition-colors"
                      >
                        <td className="px-5 py-3.5">
                          <p className="font-semibold text-white">
                            {member.nombre}{' '}
                            {isSelf && (
                              <span className="text-xs font-normal text-[#94A3B8]">
                                (Tú)
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-[#94A3B8]">
                            {member.email || 'Sin correo'} · {member.telefono}
                          </p>
                        </td>

                        <td className="px-4 py-3.5">
                          <span className={`text-xs font-semibold ${roleColor}`}>
                            {formatRoleLabel(member.rol)}
                          </span>
                        </td>

                        <td className="px-5 py-3.5 text-right">
                          {isSuperAdmin ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-[#FACC15]/40 bg-[#FACC15]/10 px-2.5 py-1 text-[11px] font-semibold text-[#FACC15]">
                              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                              Cuenta Principal Blindada (SUPER_ADMIN)
                            </span>
                          ) : isSelf ? (
                            <span className="text-xs text-[#64748B]">
                              Sesión activa protegida
                            </span>
                          ) : (
                            <div className="inline-flex flex-wrap items-center justify-end gap-2">
                              <select
                                aria-label={`Cambiar rol de ${member.nombre}`}
                                value={member.rol}
                                disabled={isUpdating || isResetting}
                                onChange={(e) =>
                                  handleRoleChange(
                                    member,
                                    e.target.value as TeamRole
                                  )
                                }
                                className="rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#FACC15] disabled:opacity-50"
                              >
                                <option value="coordinador">Coordinador</option>
                                <option value="moderador">Moderador</option>
                                <option value="admin">Administrador</option>
                              </select>

                              {(member.rol === 'coordinador' ||
                                member.rol === 'moderador') && (
                                <button
                                  type="button"
                                  disabled={isUpdating || isResetting || !member.email}
                                  onClick={() =>
                                    void handleSendPasswordReset(member)
                                  }
                                  title="Enviar correo para crear o restablecer contraseña"
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#FACC15]/35 bg-[#FACC15]/10 px-2.5 py-1.5 text-xs font-medium text-[#FACC15] transition hover:bg-[#FACC15]/20 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                                >
                                  {isResetting ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <KeyRound className="h-3.5 w-3.5" />
                                  )}
                                  {isResetting
                                    ? 'Enviando...'
                                    : 'Enviar clave'}
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isUpdating || isResetting}
                                onClick={() =>
                                  handleRoleChange(member, 'pasajero')
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-xs font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                              >
                                {isUpdating ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <UserMinus className="h-3.5 w-3.5" />
                                )}
                                Quitar permisos
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Assign New Team Member Form */}
        <form
          onSubmit={handleAssignSubmit}
          className="space-y-4 rounded-xl border border-white/10 bg-[#151E32] p-6"
        >
          <div className="flex items-center gap-2.5 border-b border-white/10 pb-4">
            <UserPlus className="h-4 w-4 text-[#FACC15]" />
            <h3 className="text-base font-semibold text-white">
              Asignar Permisos de Equipo
            </h3>
          </div>

          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Busca una cuenta registrada en la tabla de usuarios para otorgarle
            acceso de Coordinador o Moderador al Centro de Control.
          </p>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#CBD5E1]">
              Buscar usuario por nombre o correo
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
              <input
                type="text"
                value={searchCandidate}
                onChange={(e) => setSearchCandidate(e.target.value)}
                placeholder="Ej. Laura Gómez o laura@..."
                className="w-full rounded-lg border border-white/10 bg-[#0B1120] py-2 pl-9 pr-3 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
              />
            </div>

            <div className="max-h-52 overflow-y-auto rounded-xl border border-white/10 bg-[#0B1120] divide-y divide-white/[0.06]">
              {nonTeamCandidates.length === 0 ? (
                <p className="p-4 text-center text-xs text-[#94A3B8]">
                  No hay usuarios disponibles con ese criterio.
                </p>
              ) : (
                nonTeamCandidates.map((u) => {
                  const isPicked = selectedCandidateId === u.id;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => setSelectedCandidateId(u.id)}
                      className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition cursor-pointer ${
                        isPicked ? 'bg-[#FACC15]/15' : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">
                          {u.nombre}
                        </p>
                        <p className="text-[11px] text-[#94A3B8] truncate">
                          {u.email || u.telefono}
                        </p>
                      </div>
                      <span className="text-[11px] text-[#64748B] shrink-0">
                        {formatRoleLabel(u.rol)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="assign-role-select"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              Rol operativo a asignar
            </label>
            <select
              id="assign-role-select"
              value={assignRole}
              onChange={(e) =>
                setAssignRole(e.target.value as 'coordinador' | 'moderador')
              }
              className="w-full rounded-lg border border-white/10 bg-[#0B1120] px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#FACC15]"
            >
              <option value="coordinador">
                Coordinador (Mapa, Moderación, Documentos, Mensajes)
              </option>
              <option value="moderador">
                Moderador (Mapa, Moderación, Semáforo, Mensajes)
              </option>
            </select>
          </div>

          <button
            type="submit"
            disabled={!selectedCandidateId || updatingId !== null}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#FACC15] px-4 py-2.5 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {updatingId !== null ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Actualizando permisos...
              </>
            ) : (
              <>
                <UserPlus className="h-4 w-4" />
                Asignar rol al equipo
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};
