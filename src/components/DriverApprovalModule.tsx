import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bike,
  Camera,
  Car,
  CheckCircle2,
  Clock,
  FileCheck2,
  FileText,
  IdCard,
  Loader2,
  Mail,
  MapPin,
  MessageSquare,
  Pencil,
  Phone,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Unlock,
  User,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  deleteUserCompletely,
  extractKycStoragePath,
  isProtectedSuperAdminAccount,
  resolveKycPhotoUrl,
  saveUserAndDocsChanges,
  sendMoxiNotification,
  setUserVerificationStatus,
  unblockUserWithResetRating,
} from '../lib/moxiService';
import {
  PRESET_REJECTION_REASONS,
  UserDocumentsGallery,
  buildUserGalleryCards,
  getDocumentChecklistSummary,
} from './UserDocumentsGallery';
import { UserDetailEditor } from './UserDetailEditor';
import {
  formatRoleLabel,
  isUserDriverCandidate,
  type MoxiUser,
  type UserDetailsUpdatePayload,
  type VerificationStatus,
} from '../types/moxi';

interface DriverApprovalModuleProps {
  users: MoxiUser[];
  loading: boolean;
  currentUser?: MoxiUser | null;
  currentUserEmail?: string;
  onDriverUpdated: (driverId: string, patch: Partial<MoxiUser>) => void;
  onDriverDeleted?: (driverId: string) => void;
}

type MainAudienceTab = 'conductores' | 'pasajeros';
type StatusFilter = 'all' | 'pendiente' | 'aprobado' | 'rechazado';

export const DriverApprovalModule: React.FC<DriverApprovalModuleProps> = ({
  users,
  loading,
  currentUser = null,
  currentUserEmail = 'Centro de Control',
  onDriverUpdated,
  onDriverDeleted,
}) => {
  const [activeTab, setActiveTab] = useState<MainAudienceTab>('conductores');
  // Default to 'all' so every user in the active tab is visible immediately
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);

  const [rejectComposerOpen, setRejectComposerOpen] = useState(false);
  const [editModeOpen, setEditModeOpen] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [savingEdits, setSavingEdits] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [directMessage, setDirectMessage] = useState('');
  const [sendingMessage, setSendingMessage] = useState(false);
  const [photoStatusResetKey, setPhotoStatusResetKey] = useState(0);
  const [quickCardLoadingKey, setQuickCardLoadingKey] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<
    | 'approve'
    | 'pending_allow'
    | 'pending_block'
    | 'reject'
    | 'unblock'
    | 'delete'
    | null
  >(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const isDriverTab = activeTab === 'conductores';
  const galleryMode = isDriverTab ? 'conductor' : 'pasajero';

  // Separate Conductores (anyone with vehiculos_documentos or vehicle/plate/license data, even admins) and Pasajeros
  const { driverUsers, passengerUsers } = useMemo(() => {
    const score = (u: MoxiUser) => {
      let s = 0;
      if (u.has_vehiculo_doc) s += 4;
      if (u.rol === 'conductor') s += 3;
      if (u.placa_url) s += 2;
      if (u.documentos_galeria.length > 0) s += 2;
      if (u.vehiculo_placa !== 'Sin placa') s += 1;
      return s;
    };

    const driversList: MoxiUser[] = [];
    const passengersList: MoxiUser[] = [];

    users.forEach((u) => {
      if (isUserDriverCandidate(u)) {
        driversList.push(u);
      } else {
        passengersList.push(u);
      }
    });

    driversList.sort((a, b) => score(b) - score(a));
    passengersList.sort((a, b) => score(b) - score(a));

    return { driverUsers: driversList, passengerUsers: passengersList };
  }, [users]);

  const drivers = isDriverTab ? driverUsers : passengerUsers;

  const counts = useMemo(() => {
    const c = { all: drivers.length, pendiente: 0, aprobado: 0, rechazado: 0 };
    drivers.forEach((d) => {
      if (d.estado_verificacion === 'aprobado') c.aprobado += 1;
      else if (d.estado_verificacion === 'rechazado') c.rechazado += 1;
      else c.pendiente += 1;
    });
    return c;
  }, [drivers]);

  const filteredDrivers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return drivers.filter((d) => {
      if (statusFilter === 'pendiente') {
        if (
          d.estado_verificacion !== 'pendiente' &&
          d.estado_verificacion !== 'en_revision' &&
          d.estado_verificacion !== 'pendiente_con_permiso' &&
          d.estado_verificacion !== 'pendiente_sin_permiso'
        ) {
          return false;
        }
      } else if (statusFilter !== 'all' && d.estado_verificacion !== statusFilter) {
        return false;
      }

      if (!q) return true;
      return (
        d.nombre.toLowerCase().includes(q) ||
        d.email.toLowerCase().includes(q) ||
        d.vehiculo_placa.toLowerCase().includes(q) ||
        (d.placas_registradas || []).some((p) => p.toLowerCase().includes(q)) ||
        d.numero_cedula.toLowerCase().includes(q) ||
        d.telefono.toLowerCase().includes(q) ||
        d.rol.toLowerCase().includes(q)
      );
    });
  }, [drivers, statusFilter, searchQuery]);

  const selectedDriver = useMemo(() => {
    if (!selectedDriverId) return null;
    return filteredDrivers.find((d) => d.id === selectedDriverId) || null;
  }, [filteredDrivers, selectedDriverId]);

  const [resolvedHeaderAvatar, setResolvedHeaderAvatar] = useState<string | null>(null);
  const rawHeaderAvatar = selectedDriver?.avatar_url || selectedDriver?.selfie_url || '';

  useEffect(() => {
    let active = true;
    if (!selectedDriver || !rawHeaderAvatar) {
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
  }, [selectedDriver?.id, rawHeaderAvatar]);

  const uploadedPhotosCount = useMemo(() => {
    if (!selectedDriver) return 0;
    const personal = buildUserGalleryCards(selectedDriver, false, galleryMode).length;
    const vehicleDocs =
      isDriverTab
        ? (selectedDriver.vehiculos_registrados || []).reduce(
            (sum, v) => sum + v.documentos.length,
            0
          )
        : 0;
    return personal + vehicleDocs;
  }, [selectedDriver, galleryMode, isDriverTab]);

  const checklistSummary = useMemo(() => {
    if (!selectedDriver) return null;
    return getDocumentChecklistSummary(selectedDriver, galleryMode);
  }, [selectedDriver, galleryMode]);

  const handleSetStatus = async (
    nextStatus: VerificationStatus,
    loadingKey: 'approve' | 'pending_allow' | 'pending_block' | 'reject',
    successMessage: string,
    reason?: string
  ) => {
    if (!selectedDriver) return;
    setFeedback(null);
    setActionLoading(loadingKey);
    try {
      const { patch, updatedTables } = await setUserVerificationStatus(
        selectedDriver.id,
        nextStatus,
        {
          reason,
          user: selectedDriver,
          enableDriver:
            isDriverTab &&
            (nextStatus === 'aprobado' || nextStatus === 'pendiente_con_permiso')
              ? true
              : undefined,
        }
      );
      onDriverUpdated(selectedDriver.id, patch);
      setPhotoStatusResetKey((k) => k + 1);
      setRejectComposerOpen(false);
      if (nextStatus === 'rechazado') setRejectionReason('');
      setFeedback({
        type: 'success',
        text:
          updatedTables.length > 0
            ? `${successMessage} (${updatedTables.join(' y ')}).`
            : successMessage,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `Error al actualizar estado: ${err.message}`
            : 'No se pudo actualizar el estado del usuario.',
      });
    } finally {
      setActionLoading(null);
    }
  };

  const handleApprove = async () => {
    if (!selectedDriver) return;
    await handleSetStatus(
      'aprobado',
      'approve',
      `${selectedDriver.nombre} quedó marcado como Aprobado completo`
    );
  };

  const handlePendingWithPermission = async () => {
    if (!selectedDriver) return;
    await handleSetStatus(
      'pendiente_con_permiso',
      'pending_allow',
      `${selectedDriver.nombre} quedó Pendiente CON permiso para trabajar`
    );
  };

  const handlePendingWithoutPermission = async () => {
    if (!selectedDriver) return;
    await handleSetStatus(
      'pendiente_sin_permiso',
      'pending_block',
      `${selectedDriver.nombre} quedó Pendiente SIN permiso para trabajar`
    );
  };

  const handleCardQuickStatus = async (
    driver: MoxiUser,
    nextStatus: VerificationStatus,
    successLabel: string
  ) => {
    setFeedback(null);
    setSelectedDriverId(driver.id);
    setQuickCardLoadingKey(`${driver.id}:${nextStatus}`);
    try {
      const { patch, updatedTables } = await setUserVerificationStatus(
        driver.id,
        nextStatus,
        {
          user: driver,
          enableDriver:
            isDriverTab &&
            (nextStatus === 'aprobado' || nextStatus === 'pendiente_con_permiso')
              ? true
              : undefined,
        }
      );
      onDriverUpdated(driver.id, patch);
      setPhotoStatusResetKey((k) => k + 1);
      setRejectComposerOpen(false);
      setFeedback({
        type: 'success',
        text:
          updatedTables.length > 0
            ? `${driver.nombre} quedó marcado como ${successLabel} (${updatedTables.join(' y ')}).`
            : `${driver.nombre} quedó marcado como ${successLabel}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `Error al actualizar estado: ${err.message}`
            : 'No se pudo actualizar el estado del usuario.',
      });
    } finally {
      setQuickCardLoadingKey(null);
    }
  };

  const executeReject = async (reason: string) => {
    if (!selectedDriver) return;
    if (!reason.trim()) {
      setFeedback({
        type: 'error',
        text: 'Escribe o selecciona un motivo claro antes de rechazar.',
      });
      return;
    }
    await handleSetStatus(
      'rechazado',
      'reject',
      `Solicitud de ${selectedDriver.nombre} rechazada con motivo registrado`,
      reason.trim()
    );
  };

  const handleSendDirectMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriver) return;
    const clean = directMessage.trim();
    if (!clean) {
      setFeedback({
        type: 'error',
        text: 'Escribe un mensaje directo antes de pulsar Enviar mensaje.',
      });
      return;
    }

    setFeedback(null);
    setSendingMessage(true);
    try {
      await sendMoxiNotification({
        titulo: `Mensaje de administración (${formatRoleLabel(selectedDriver.rol)})`,
        mensaje: clean,
        tipo: 'directo',
        audiencia: isDriverTab ? 'conductores' : 'pasajeros',
        destinatario_id: selectedDriver.id,
        destinatario_nombre: selectedDriver.nombre,
        prioridad: 'importante',
        enviado_por: currentUserEmail,
      });
      setDirectMessage('');
      setFeedback({
        type: 'success',
        text: `Mensaje directo enviado a ${selectedDriver.nombre} sin modificar su estado.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo enviar el mensaje directo: ${err.message}`
            : 'Error al enviar la notificación.',
      });
    } finally {
      setSendingMessage(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!selectedDriver) return;
    if (isProtectedSuperAdminAccount(selectedDriver)) {
      setDeleteModalOpen(false);
      setFeedback({
        type: 'error',
        text: 'Cuenta Principal Blindada (SUPER_ADMIN): esta cuenta no puede ser eliminada.',
      });
      return;
    }
    setFeedback(null);
    setActionLoading('delete');
    try {
      const { deletedTables } = await deleteUserCompletely(selectedDriver);
      const removedName = selectedDriver.nombre;
      const removedId = selectedDriver.id;
      setDeleteModalOpen(false);
      setSelectedDriverId(null);
      if (onDriverDeleted) {
        onDriverDeleted(removedId);
      }
      setFeedback({
        type: 'success',
        text: `Usuario "${removedName}" eliminado definitivamente de ${deletedTables.join(' y ')}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo eliminar el usuario: ${err.message}`
            : 'Error al eliminar usuario en Supabase.',
      });
    } finally {
      setActionLoading(null);
    }
  };

  const handleUnblock = async () => {
    if (!selectedDriver) return;
    setFeedback(null);
    setActionLoading('unblock');
    try {
      await unblockUserWithResetRating(selectedDriver.id);
      onDriverUpdated(selectedDriver.id, {
        bloqueado: false,
        calificacion: 2.0,
      });
      setFeedback({
        type: 'success',
        text: `${selectedDriver.nombre} ha sido desbloqueado. Calificación reiniciada a 2.0 ★ (Precaución).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `Error al desbloquear usuario: ${err.message}`
            : 'No se pudo desbloquear el usuario.',
      });
    } finally {
      setActionLoading(null);
    }
  };

  const handleSaveEdits = async (payload: UserDetailsUpdatePayload) => {
    if (!selectedDriver) return;
    setFeedback(null);
    setSavingEdits(true);
    try {
      const { updatedUser, updatedTables } = await saveUserAndDocsChanges(
        selectedDriver,
        payload,
        { actor: currentUser }
      );
      onDriverUpdated(selectedDriver.id, updatedUser);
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

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeReject(rejectionReason);
  };

  const getStatusLabel = (status: VerificationStatus) => {
    switch (status) {
      case 'aprobado':
        return { text: 'Aprobado completo', color: 'text-emerald-400' };
      case 'pendiente_con_permiso':
        return { text: 'Pend. CON permiso', color: 'text-[#FACC15]' };
      case 'pendiente_sin_permiso':
        return { text: 'Pend. SIN permiso', color: 'text-orange-400' };
      case 'rechazado':
        return { text: 'Rechazado', color: 'text-red-400' };
      case 'en_revision':
        return { text: 'En revisión', color: 'text-[#FACC15]' };
      default:
        return { text: 'Pendiente', color: 'text-[#FACC15]' };
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-white">
            Aprobación de Conductores y Documentos
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            {isDriverTab
              ? 'Conductores y administradores con vehículo registrado: documentos personales, tarjeta de propiedad, licencia con vigencia y placa en vivo.'
              : 'Pasajeros registrados: perfil / selfie, selfie con cédula y cédula de ciudadanía (frente y reverso).'}
          </p>
        </div>

        {/* Two Main Audience Tabs: Conductores vs Pasajeros */}
        <div
          role="tablist"
          aria-label="Separación entre Conductores y Pasajeros"
          className="inline-flex rounded-xl border border-white/10 bg-[#151E32] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={isDriverTab}
            onClick={() => {
              setActiveTab('conductores');
              setSelectedDriverId(null);
              setEditModeOpen(false);
              setRejectComposerOpen(false);
              setStatusFilter('all');
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition cursor-pointer whitespace-nowrap ${
              isDriverTab
                ? 'bg-[#FACC15] text-[#0B1120] shadow-sm'
                : 'text-[#CBD5E1] hover:bg-white/[0.04] hover:text-white'
            }`}
          >
            <Bike className="h-4 w-4" />
            <span>Conductores</span>
            <span
              className={`rounded-md px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                isDriverTab
                  ? 'bg-[#0B1120]/15 text-[#0B1120]'
                  : 'bg-white/10 text-[#94A3B8]'
              }`}
            >
              {driverUsers.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={!isDriverTab}
            onClick={() => {
              setActiveTab('pasajeros');
              setSelectedDriverId(null);
              setEditModeOpen(false);
              setRejectComposerOpen(false);
              setStatusFilter('all');
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition cursor-pointer whitespace-nowrap ${
              !isDriverTab
                ? 'bg-[#FACC15] text-[#0B1120] shadow-sm'
                : 'text-[#CBD5E1] hover:bg-white/[0.04] hover:text-white'
            }`}
          >
            <User className="h-4 w-4" />
            <span>Pasajeros</span>
            <span
              className={`rounded-md px-1.5 py-0.5 font-mono text-xs tabular-nums ${
                !isDriverTab
                  ? 'bg-[#0B1120]/15 text-[#0B1120]'
                  : 'bg-white/10 text-[#94A3B8]'
              }`}
            >
              {passengerUsers.length}
            </span>
          </button>
        </div>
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

      {/* Split View */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[360px_1fr] items-start">
        {/* Left Column: Users & Drivers Queue */}
        <div className="flex h-[720px] flex-col overflow-hidden rounded-xl border border-white/10 bg-[#151E32]">
          <div className="space-y-3 border-b border-white/10 p-4">
            <div className="grid grid-cols-4 gap-1 rounded-lg border border-white/10 bg-[#0B1120] p-1">
              {(
                [
                  { id: 'all', label: `Todos (${counts.all})` },
                  { id: 'pendiente', label: `Pend. (${counts.pendiente})` },
                  { id: 'aprobado', label: `Aprob. (${counts.aprobado})` },
                  { id: 'rechazado', label: `Rech. (${counts.rechazado})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-md px-1.5 py-1.5 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-[#FACC15] text-[#0B1120] font-semibold'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isDriverTab
                    ? 'Buscar nombre, cédula, correo o placa...'
                    : 'Buscar pasajero, cédula o correo...'
                }
                className="w-full rounded-lg border border-white/10 bg-[#0B1120] py-2 pl-9 pr-3 text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
            {loading && drivers.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#94A3B8]">
                Cargando usuarios y expedientes...
              </div>
            ) : filteredDrivers.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                <FileText className="h-8 w-8 text-[#475569]" />
                <p className="mt-3 text-sm font-medium text-white">
                  {users.length === 0
                    ? 'No se recibieron registros de usuarios'
                    : 'Sin usuarios en esta bandeja'}
                </p>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  {users.length === 0
                    ? 'Verifica las políticas RLS de lectura (SELECT) en las tablas usuarios y vehiculos_documentos en Supabase.'
                    : 'Cambia el filtro superior para ver todos los usuarios registrados.'}
                </p>
              </div>
            ) : (
              filteredDrivers.map((driver) => {
                const isSelected = selectedDriver?.id === driver.id;
                const statusInfo = getStatusLabel(driver.estado_verificacion);
                const photoCount =
                  buildUserGalleryCards(driver, false, galleryMode).length +
                  (isDriverTab
                    ? (driver.vehiculos_registrados || []).reduce(
                        (sum, v) => sum + v.documentos.length,
                        0
                      )
                    : 0);

                const isCardSuperAdmin = isProtectedSuperAdminAccount(driver);

                return (
                  <div
                    key={driver.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedDriverId(driver.id);
                      setRejectComposerOpen(false);
                      setEditModeOpen(false);
                      setRejectionReason('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedDriverId(driver.id);
                        setRejectComposerOpen(false);
                        setEditModeOpen(false);
                        setRejectionReason('');
                      }
                    }}
                    className={`w-full px-4 py-3.5 text-left transition cursor-pointer ${
                      isSelected ? 'bg-[#FACC15]/10' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-white truncate">
                        {driver.nombre}
                      </span>
                      <span
                        className={`text-xs font-semibold shrink-0 ${statusInfo.color}`}
                      >
                        {statusInfo.text}
                      </span>
                    </div>

                    {/* Prominent Cedula Number inside list card */}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                          driver.numero_cedula
                            ? 'border-[#FACC15]/35 bg-[#FACC15]/10 text-[#FACC15]'
                            : 'border-white/10 bg-white/[0.04] text-[#94A3B8]'
                        }`}
                      >
                        <IdCard className="h-3 w-3 shrink-0" />
                        {driver.numero_cedula
                          ? `CC ${driver.numero_cedula}`
                          : 'Sin cédula'}
                      </span>

                      {isCardSuperAdmin && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#FACC15]/45 bg-[#FACC15]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#FACC15]">
                          <ShieldCheck className="h-3 w-3 shrink-0" />
                          SUPER_ADMIN
                        </span>
                      )}

                      {isDriverTab && driver.vehiculo_placa !== 'Sin placa' && (
                        <span className="rounded border border-white/15 bg-[#0B1120] px-1.5 py-0.5 font-mono text-[11px] font-bold text-white uppercase">
                          {driver.vehiculo_placa}
                        </span>
                      )}
                    </div>

                    <p className="mt-1 text-xs text-[#94A3B8] truncate">
                      {formatRoleLabel(driver.rol)}
                      {isDriverTab && driver.rol !== 'conductor'
                        ? ' · Con vehículo'
                        : ''}
                      {isDriverTab && (driver.vehiculo_marca || driver.vehiculo_modelo)
                        ? ` · ${driver.vehiculo_marca} ${driver.vehiculo_modelo}`
                        : ''}
                    </p>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[#64748B]">
                      <span className="truncate">
                        {driver.email || driver.telefono}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[#94A3B8] tabular-nums">
                        <Camera className="h-3 w-3 text-[#FACC15]" />
                        {photoCount}
                      </span>
                    </div>

                    {/* Quick manual status buttons — always available on every user card (drivers & passengers), regardless of missing docs */}
                    <div
                      className="mt-2.5 grid grid-cols-2 gap-1.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={quickCardLoadingKey !== null}
                        onClick={() =>
                          void handleCardQuickStatus(
                            driver,
                            'aprobado',
                            'Aprobado completo'
                          )
                        }
                        className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                          driver.estado_verificacion === 'aprobado'
                            ? 'bg-emerald-500 text-[#0B1120]'
                            : 'border border-emerald-500/40 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/25'
                        }`}
                      >
                        {quickCardLoadingKey === `${driver.id}:aprobado` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">Aprobado completo</span>
                      </button>

                      <button
                        type="button"
                        disabled={quickCardLoadingKey !== null}
                        onClick={() =>
                          void handleCardQuickStatus(
                            driver,
                            'pendiente_con_permiso',
                            'Pendiente CON permiso para trabajar'
                          )
                        }
                        className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                          driver.estado_verificacion === 'pendiente_con_permiso'
                            ? 'bg-[#FACC15] text-[#0B1120]'
                            : 'border border-[#FACC15]/40 bg-[#FACC15]/10 text-[#FACC15] hover:bg-[#FACC15]/20'
                        }`}
                      >
                        {quickCardLoadingKey ===
                        `${driver.id}:pendiente_con_permiso` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Clock className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">CON permiso</span>
                      </button>

                      <button
                        type="button"
                        disabled={quickCardLoadingKey !== null}
                        onClick={() =>
                          void handleCardQuickStatus(
                            driver,
                            'pendiente_sin_permiso',
                            'Pendiente SIN permiso para trabajar'
                          )
                        }
                        className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                          driver.estado_verificacion === 'pendiente_sin_permiso'
                            ? 'bg-orange-500 text-[#0B1120]'
                            : 'border border-orange-500/40 bg-orange-500/12 text-orange-300 hover:bg-orange-500/25'
                        }`}
                      >
                        {quickCardLoadingKey ===
                        `${driver.id}:pendiente_sin_permiso` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <AlertCircle className="h-3 w-3 shrink-0" />
                        )}
                        <span className="truncate">SIN permiso</span>
                      </button>

                      <button
                        type="button"
                        disabled={quickCardLoadingKey !== null}
                        onClick={() => {
                          setSelectedDriverId(driver.id);
                          setEditModeOpen(false);
                          setRejectComposerOpen(true);
                          setRejectionReason('');
                        }}
                        className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                          driver.estado_verificacion === 'rechazado'
                            ? 'bg-red-500 text-white'
                            : 'border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                        }`}
                      >
                        <XCircle className="h-3 w-3 shrink-0" />
                        <span className="truncate">Rechazar</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Large Document Inspector & Editor */}
        <div className="rounded-xl border border-white/10 bg-[#151E32] p-6">
          {!selectedDriver ? (
            <div className="flex h-[670px] flex-col items-center justify-center text-center">
              <Car className="h-10 w-10 text-[#475569]" />
              <p className="mt-3 text-base font-semibold text-white">
                Selecciona un usuario para revisar su expediente
              </p>
              <p className="mt-1 text-sm text-[#94A3B8]">
                Visualiza y edita sus datos, vehículo y todas las fotografías
                cargadas.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Driver / Passenger Header + Full Mobile-Parity Profile Card */}
              <div className="space-y-5 border-b border-white/10 pb-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-4 min-w-0">
                    {(resolvedHeaderAvatar || selectedDriver.avatar_url || selectedDriver.selfie_url) && (
                      <img
                        src={
                          resolvedHeaderAvatar ||
                          selectedDriver.avatar_url ||
                          selectedDriver.selfie_url ||
                          ''
                        }
                        alt={selectedDriver.nombre}
                        referrerPolicy="no-referrer"
                        className="h-16 w-16 shrink-0 rounded-xl border border-white/15 object-cover bg-[#0B1120]"
                      />
                    )}
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="text-xl font-bold text-white">
                          {selectedDriver.nombre}
                        </h3>
                        {isProtectedSuperAdminAccount(selectedDriver) && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#FACC15]/45 bg-[#FACC15]/15 px-2 py-0.5 text-[11px] font-semibold text-[#FACC15]">
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                            Cuenta Principal Blindada (SUPER_ADMIN)
                          </span>
                        )}
                        <span className="text-xs font-medium text-[#CBD5E1]">
                          · {formatRoleLabel(selectedDriver.rol)}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            getStatusLabel(selectedDriver.estado_verificacion)
                              .color
                          }`}
                        >
                          ·{' '}
                          {
                            getStatusLabel(selectedDriver.estado_verificacion)
                              .text
                          }
                        </span>
                        <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                          · {selectedDriver.calificacion.toFixed(1)} ★ ·{' '}
                          {uploadedPhotosCount} fotos
                        </span>
                      </div>

                      {/* Prominent Cedula, Registered Plates & Delivered Summary */}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditModeOpen(true);
                            setRejectComposerOpen(false);
                          }}
                          title="Haz clic para editar el número de cédula"
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                            selectedDriver.numero_cedula
                              ? 'border-[#FACC15]/45 bg-[#FACC15]/12 text-[#FACC15] hover:bg-[#FACC15]/20'
                              : 'border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                          }`}
                        >
                          <IdCard className="h-3.5 w-3.5 shrink-0" />
                          <span>Cédula:</span>
                          <span className="font-mono tracking-wide text-white">
                            {selectedDriver.numero_cedula || 'Sin registrar'}
                          </span>
                          <Pencil className="h-3 w-3 opacity-75" />
                        </button>

                        {isDriverTab &&
                          (selectedDriver.has_vehiculo_doc ||
                            selectedDriver.vehiculo_placa !== 'Sin placa') &&
                          (selectedDriver.placas_registradas &&
                          selectedDriver.placas_registradas.length > 0
                            ? selectedDriver.placas_registradas
                            : [selectedDriver.vehiculo_placa]
                          )
                            .filter((p) => p && p !== 'Sin placa')
                            .map((plate) => (
                              <div
                                key={plate}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#0B1120] bg-[#FACC15] px-2.5 py-1 text-xs font-semibold text-[#0B1120]"
                              >
                                <Car className="h-3.5 w-3.5 shrink-0" />
                                <span className="font-mono font-bold tracking-wider uppercase">
                                  {plate}
                                </span>
                              </div>
                            ))}

                        {checklistSummary && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                                checklistSummary.missingLabels.length === 0
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                  : 'border-white/15 bg-[#0B1120] text-white'
                              }`}
                            >
                              <FileCheck2 className="h-3.5 w-3.5 shrink-0" />
                              Entregados ({checklistSummary.uploadedCount}/
                              {checklistSummary.totalRequired})
                            </span>
                            {checklistSummary.missingLabels.length > 0 && (
                              <span className="inline-flex items-center rounded-lg border border-[#FACC15]/40 bg-[#FACC15]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FACC15]">
                                Falta: {checklistSummary.missingLabels.join(', ')}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <p className="text-[11px] font-mono text-[#64748B]">
                        Fuente: usuarios
                        {selectedDriver.has_vehiculo_doc
                          ? ` + ${selectedDriver.raw_vehiculo_docs?.length || 1} fila(s) en vehiculos_documentos`
                          : ' (sin fila vinculada en vehiculos_documentos)'}
                      </p>
                    </div>
                  </div>

                  {/* Quick Edit / Unblock Buttons */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditModeOpen((prev) => !prev);
                        setRejectComposerOpen(false);
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                        editModeOpen
                          ? 'border-[#FACC15] bg-[#FACC15]/15 text-[#FACC15]'
                          : 'border-white/15 bg-[#0B1120] text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-white'
                      }`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Editar datos
                    </button>

                    {(selectedDriver.bloqueado ||
                      selectedDriver.calificacion <= 1.4) && (
                      <button
                        type="button"
                        onClick={() => void handleUnblock()}
                        disabled={actionLoading !== null}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#FACC15]/40 bg-[#FACC15]/10 px-3.5 py-2 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/20 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        {actionLoading === 'unblock' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Unlock className="h-3.5 w-3.5" />
                        )}
                        Desbloquear (2.0 ★)
                      </button>
                    )}
                  </div>
                </div>

                {/* Complete Personal Data Sheet (identical parity with Mobile Admin) */}
                <div className="grid grid-cols-1 gap-3 rounded-xl border border-white/10 bg-[#0B1120] p-4 sm:grid-cols-2 xl:grid-cols-3">
                  <div className="flex items-start gap-2.5">
                    <Phone className="mt-0.5 h-4 w-4 shrink-0 text-[#FACC15]" />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[#94A3B8]">
                        Celular
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold text-white">
                          {selectedDriver.telefono}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                            selectedDriver.telefono_otp_verificado
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                              : 'border-white/15 bg-white/5 text-[#94A3B8]'
                          }`}
                        >
                          {selectedDriver.telefono_otp_verificado
                            ? 'OTP OK'
                            : 'Sin verificar OTP'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <Mail className="mt-0.5 h-4 w-4 shrink-0 text-[#FACC15]" />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[#94A3B8]">
                        Correo electrónico
                      </p>
                      <p className="truncate text-xs font-semibold text-white">
                        {selectedDriver.email || 'No registrado'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#FACC15]" />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[#94A3B8]">
                        Ciudad
                      </p>
                      <p className="truncate text-xs font-semibold text-white">
                        {selectedDriver.ciudad || 'Sin registrar'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <Users className="mt-0.5 h-4 w-4 shrink-0 text-[#FACC15]" />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[#94A3B8]">
                        Contacto de emergencia
                      </p>
                      <p className="truncate text-xs font-semibold text-white">
                        {selectedDriver.contacto_emergencia_nombre ||
                        selectedDriver.contacto_emergencia_telefono
                          ? `${selectedDriver.contacto_emergencia_nombre || 'Contacto'}${
                              selectedDriver.contacto_emergencia_telefono
                                ? ` · ${selectedDriver.contacto_emergencia_telefono}`
                                : ''
                            }`
                          : 'Sin registrar'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#FACC15]" />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-[#94A3B8]">
                        Términos y Ley 1581
                      </p>
                      <span
                        className={`mt-0.5 inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                          selectedDriver.terminos_ley_1581_aceptados
                            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                            : 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        {selectedDriver.terminos_ley_1581_aceptados
                          ? 'Aceptados'
                          : 'Sin registro previo'}
                      </span>
                    </div>
                  </div>

                  {isDriverTab && (
                    <div className="flex items-start gap-2.5">
                      <Car className="mt-0.5 h-4 w-4 shrink-0 text-[#FACC15]" />
                      <div className="min-w-0">
                        <p className="text-[11px] font-medium text-[#94A3B8]">
                          Vehículo registrado
                        </p>
                        <p className="truncate text-xs font-semibold text-white">
                          {selectedDriver.vehiculo_marca || 'Sin marca'}{' '}
                          {selectedDriver.vehiculo_modelo}
                          {selectedDriver.vehiculo_color
                            ? ` (${selectedDriver.vehiculo_color})`
                            : ''}
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                {selectedDriver.motivo_rechazo && (
                  <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-red-200">
                    Motivo de rechazo / observación:{' '}
                    <span className="font-semibold">
                      {selectedDriver.motivo_rechazo}
                    </span>
                  </p>
                )}

                {/* Direct Message Box (does NOT change verification status) */}
                <form
                  onSubmit={(e) => void handleSendDirectMessage(e)}
                  className="flex flex-wrap items-center gap-2.5 rounded-xl border border-white/10 bg-[#0B1120] p-3"
                >
                  <MessageSquare className="h-4 w-4 shrink-0 text-[#FACC15]" />
                  <input
                    type="text"
                    value={directMessage}
                    onChange={(e) => setDirectMessage(e.target.value)}
                    placeholder="Escribe un mensaje directo, motivo u observación..."
                    className="flex-1 min-w-[220px] rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
                  />
                  <button
                    type="submit"
                    disabled={sendingMessage || !directMessage.trim()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#151E32] border border-[#FACC15]/45 px-3.5 py-2 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/15 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {sendingMessage ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    Enviar mensaje
                  </button>
                </form>

                {/* All 4 operational status buttons always enabled (even without 100% docs and for SUPER_ADMIN), plus delete protection */}
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <button
                      type="button"
                      onClick={() => void handleApprove()}
                      disabled={actionLoading !== null}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        selectedDriver.estado_verificacion === 'aprobado'
                          ? 'bg-emerald-500 text-[#0B1120]'
                          : 'border border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      }`}
                    >
                      {actionLoading === 'approve' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>Aprobado completo</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handlePendingWithPermission()}
                      disabled={actionLoading !== null}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        selectedDriver.estado_verificacion ===
                        'pendiente_con_permiso'
                          ? 'bg-[#FACC15] text-[#0B1120]'
                          : 'border border-[#FACC15]/45 bg-[#FACC15]/12 text-[#FACC15] hover:bg-[#FACC15]/22'
                      }`}
                    >
                      {actionLoading === 'pending_allow' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>Pendiente CON permiso para trabajar</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handlePendingWithoutPermission()}
                      disabled={actionLoading !== null}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        selectedDriver.estado_verificacion ===
                        'pendiente_sin_permiso'
                          ? 'bg-orange-500 text-[#0B1120]'
                          : 'border border-orange-500/45 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25'
                      }`}
                    >
                      {actionLoading === 'pending_block' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>Pendiente SIN permiso para trabajar</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setRejectComposerOpen((prev) => !prev);
                        setEditModeOpen(false);
                      }}
                      disabled={actionLoading !== null}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        selectedDriver.estado_verificacion === 'rechazado'
                          ? 'bg-red-500 text-white'
                          : 'border border-red-500/45 bg-red-500/12 text-red-300 hover:bg-red-500/22'
                      }`}
                    >
                      <XCircle className="h-3.5 w-3.5 shrink-0" />
                      <span>Rechazar</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] text-[#94A3B8]">
                      {isProtectedSuperAdminAccount(selectedDriver)
                        ? 'Blindaje activo solo contra eliminación, bloqueo externo o cambio de rol. Puedes gestionar libremente el estado operativo de conductor.'
                        : 'Puedes aprobar o habilitar este usuario manualmente en cualquier momento aunque le falten documentos.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setDeleteModalOpen(true)}
                      disabled={
                        actionLoading !== null ||
                        isProtectedSuperAdminAccount(selectedDriver)
                      }
                      title={
                        isProtectedSuperAdminAccount(selectedDriver)
                          ? 'Cuenta Principal Blindada (SUPER_ADMIN): no se puede eliminar.'
                          : undefined
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/50 bg-[#0B1120] px-3 py-2 text-xs font-semibold text-red-400 transition hover:bg-red-500/20 hover:text-red-200 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {isProtectedSuperAdminAccount(selectedDriver)
                          ? 'Eliminación blindada'
                          : 'Eliminar usuario'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Inline Edit User & Vehicle Docs Form */}
              {editModeOpen && (
                <UserDetailEditor
                  user={selectedDriver}
                  currentUser={currentUser}
                  saving={savingEdits}
                  onSave={handleSaveEdits}
                  onCancel={() => setEditModeOpen(false)}
                />
              )}

              {/* Inline Rejection Reason Form */}
              {rejectComposerOpen && (
                <form
                  onSubmit={(e) => void handleReject(e)}
                  className="space-y-4 rounded-xl border border-red-500/35 bg-[#0B1120] p-5"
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

                  <textarea
                    rows={3}
                    required
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    placeholder="Describe qué documento debe corregir o volver a subir el conductor..."
                    className="w-full rounded-lg border border-white/10 bg-[#151E32] p-3 text-sm text-white placeholder-[#64748B] outline-none focus:border-red-400"
                  />

                  <div className="flex justify-end gap-3">
                    <button
                      type="submit"
                      disabled={actionLoading === 'reject'}
                      className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-600 disabled:opacity-60 cursor-pointer"
                    >
                      {actionLoading === 'reject' ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Registrando rechazo...
                        </>
                      ) : (
                        'Confirmar rechazo'
                      )}
                    </button>
                  </div>
                </form>
              )}

              {/* Dynamic Gallery of All KYC Photos & Documents */}
              <UserDocumentsGallery
                user={selectedDriver}
                mode={galleryMode}
                showMissingDriverSlots={true}
                onApprove={handleApprove}
                onRejectWithReason={executeReject}
                onUserPatched={onDriverUpdated}
                actionLoading={
                  actionLoading === 'approve' || actionLoading === 'reject'
                    ? actionLoading
                    : null
                }
                columnsClassName="grid-cols-1 gap-5 md:grid-cols-2"
                statusResetKey={photoStatusResetKey}
              />
            </div>
          )}
        </div>
      </div>
      {/* In-app Confirmation Modal for Permanent User Deletion */}
      {deleteModalOpen && selectedDriver && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar eliminación de usuario"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1120]/85 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md space-y-5 rounded-2xl border border-red-500/40 bg-[#151E32] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-500/15 text-red-400">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div>
                  <h4 className="text-base font-bold text-white">
                    ¿Eliminar usuario por completo?
                  </h4>
                  <p className="text-xs text-[#94A3B8]">
                    Esta acción no se puede deshacer.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                className="text-[#94A3B8] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-white/10 bg-[#0B1120] p-4 text-xs text-[#CBD5E1] space-y-1">
              <p>
                <span className="text-[#94A3B8]">Usuario:</span>{' '}
                <span className="font-semibold text-white">
                  {selectedDriver.nombre}
                </span>
              </p>
              <p>
                <span className="text-[#94A3B8]">Correo:</span>{' '}
                <span className="font-mono">
                  {selectedDriver.email || 'Sin correo'}
                </span>
              </p>
              {selectedDriver.numero_cedula && (
                <p>
                  <span className="text-[#94A3B8]">Cédula:</span>{' '}
                  <span className="font-mono">
                    {selectedDriver.numero_cedula}
                  </span>
                </p>
              )}
              <p className="pt-2 text-red-300">
                Se borrará su registro de <span className="font-mono">usuarios</span>
                {selectedDriver.has_vehiculo_doc ? (
                  <>
                    {' '}
                    y sus filas vinculadas en{' '}
                    <span className="font-mono">vehiculos_documentos</span>
                  </>
                ) : null}
                .
              </p>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteModalOpen(false)}
                disabled={actionLoading === 'delete'}
                className="rounded-lg border border-white/10 bg-[#0B1120] px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:text-white cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteUser()}
                disabled={actionLoading === 'delete'}
                className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-600 cursor-pointer disabled:opacity-60"
              >
                {actionLoading === 'delete' ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Eliminando...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" />
                    Sí, eliminar definitivamente
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
