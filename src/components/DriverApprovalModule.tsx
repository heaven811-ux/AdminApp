import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Bike,
  Camera,
  Car,
  CheckCircle2,
  FileText,
  IdCard,
  Loader2,
  Pencil,
  Search,
  Unlock,
  User,
  XCircle,
} from 'lucide-react';
import {
  approveDriverAccount,
  rejectDriverAccount,
  saveUserAndDocsChanges,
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
  isUserDriverCandidate,
  type MoxiUser,
  type UserDetailsUpdatePayload,
  type VerificationStatus,
} from '../types/moxi';

interface DriverApprovalModuleProps {
  users: MoxiUser[];
  loading: boolean;
  onDriverUpdated: (driverId: string, patch: Partial<MoxiUser>) => void;
}

type MainAudienceTab = 'conductores' | 'pasajeros';
type StatusFilter = 'all' | 'pendiente' | 'aprobado' | 'rechazado';

export const DriverApprovalModule: React.FC<DriverApprovalModuleProps> = ({
  users,
  loading,
  onDriverUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<MainAudienceTab>('conductores');
  // Default to 'all' so every user in the active tab is visible immediately
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);

  const [rejectComposerOpen, setRejectComposerOpen] = useState(false);
  const [editModeOpen, setEditModeOpen] = useState(false);
  const [savingEdits, setSavingEdits] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionLoading, setActionLoading] = useState<
    'approve' | 'reject' | 'unblock' | null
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
          d.estado_verificacion !== 'en_revision'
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
    if (filteredDrivers.length === 0) return null;
    const found = filteredDrivers.find((d) => d.id === selectedDriverId);
    return found || filteredDrivers[0];
  }, [filteredDrivers, selectedDriverId]);

  const uploadedPhotosCount = useMemo(() => {
    if (!selectedDriver) return 0;
    return buildUserGalleryCards(selectedDriver, false, galleryMode).length;
  }, [selectedDriver, galleryMode]);

  const handleApprove = async () => {
    if (!selectedDriver) return;
    setFeedback(null);
    setActionLoading('approve');
    try {
      await approveDriverAccount(selectedDriver.id);
      onDriverUpdated(selectedDriver.id, {
        estado_verificacion: 'aprobado',
        motivo_rechazo: null,
      });
      setRejectComposerOpen(false);
      setFeedback({
        type: 'success',
        text: `${selectedDriver.nombre} ha sido aprobado en usuarios y vehiculos_documentos.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `Error al aprobar conductor: ${err.message}`
            : 'No se pudo aprobar el conductor.',
      });
    } finally {
      setActionLoading(null);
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

    setFeedback(null);
    setActionLoading('reject');
    try {
      await rejectDriverAccount(selectedDriver.id, reason.trim());
      onDriverUpdated(selectedDriver.id, {
        estado_verificacion: 'rechazado',
        motivo_rechazo: reason.trim(),
      });
      setRejectComposerOpen(false);
      setRejectionReason('');
      setFeedback({
        type: 'success',
        text: `Solicitud de ${selectedDriver.nombre} rechazada con motivo registrado.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `Error al rechazar documentos: ${err.message}`
            : 'No se pudo registrar el rechazo.',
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
        payload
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
        return { text: 'Aprobado', color: 'text-emerald-400' };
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
                const photoCount = buildUserGalleryCards(
                  driver,
                  false,
                  galleryMode
                ).length;

                return (
                  <button
                    key={driver.id}
                    type="button"
                    onClick={() => {
                      setSelectedDriverId(driver.id);
                      setRejectComposerOpen(false);
                      setEditModeOpen(false);
                      setRejectionReason('');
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
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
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
                  </button>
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
              {/* Driver Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
                <div className="flex items-start gap-4">
                  {(selectedDriver.avatar_url || selectedDriver.selfie_url) && (
                    <img
                      src={
                        selectedDriver.avatar_url ||
                        selectedDriver.selfie_url ||
                        ''
                      }
                      alt={selectedDriver.nombre}
                      referrerPolicy="no-referrer"
                      className="h-14 w-14 shrink-0 rounded-xl border border-white/15 object-cover bg-[#0B1120]"
                    />
                  )}
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-xl font-bold text-white">
                        {selectedDriver.nombre}
                      </h3>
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
                    {/* Prominent Cedula & Registered Plate Badges */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <div
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                          selectedDriver.numero_cedula
                            ? 'border-[#FACC15]/45 bg-[#FACC15]/12 text-[#FACC15]'
                            : 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        <IdCard className="h-3.5 w-3.5 shrink-0" />
                        <span>Cédula / Doc:</span>
                        <span className="font-mono tracking-wide text-white">
                          {selectedDriver.numero_cedula || 'Sin registrar'}
                        </span>
                      </div>

                      {isDriverTab &&
                        (selectedDriver.placas_registradas &&
                        selectedDriver.placas_registradas.length > 0
                          ? selectedDriver.placas_registradas
                          : [selectedDriver.vehiculo_placa]
                        ).map((plate) => (
                          <div
                            key={plate}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                              plate !== 'Sin placa'
                                ? 'border-[#0B1120] bg-[#FACC15] text-[#0B1120]'
                                : 'border-white/15 bg-[#0B1120] text-[#94A3B8]'
                            }`}
                          >
                            <Car className="h-3.5 w-3.5 shrink-0" />
                            <span className="font-mono font-bold tracking-wider uppercase">
                              {plate}
                            </span>
                          </div>
                        ))}
                    </div>

                    <p className="text-xs text-[#94A3B8]">
                      {selectedDriver.email || 'Sin correo'} ·{' '}
                      {selectedDriver.telefono}
                      {isDriverTab && (
                        <>
                          {' '}
                          · Vehículo:{' '}
                          <span className="text-[#E2E8F0]">
                            {selectedDriver.vehiculo_marca || 'Sin marca'}{' '}
                            {selectedDriver.vehiculo_modelo}
                            {selectedDriver.vehiculo_color
                              ? ` (${selectedDriver.vehiculo_color})`
                              : ''}
                          </span>
                        </>
                      )}
                    </p>
                    <p className="text-[11px] font-mono text-[#64748B]">
                      Fuente: usuarios
                      {selectedDriver.has_vehiculo_doc
                        ? ` + ${(selectedDriver.raw_vehiculo_docs?.length || 1)} fila(s) en vehiculos_documentos`
                        : ' (sin fila vinculada en vehiculos_documentos)'}
                    </p>
                    {selectedDriver.motivo_rechazo && (
                      <p className="pt-1 text-xs text-red-300">
                        Motivo de rechazo / observación:{' '}
                        <span className="font-medium">
                          {selectedDriver.motivo_rechazo}
                        </span>
                      </p>
                    )}
                  </div>
                </div>

                {/* Quick Decision Buttons */}
                <div className="flex flex-wrap items-center gap-2.5">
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

                  <button
                    type="button"
                    onClick={() => {
                      setRejectComposerOpen((prev) => !prev);
                      setEditModeOpen(false);
                    }}
                    disabled={actionLoading !== null}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    <XCircle className="h-4 w-4" />
                    Rechazar
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleApprove()}
                    disabled={actionLoading !== null}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#FACC15] px-4 py-2 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {actionLoading === 'approve' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Aprobando...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-4 w-4" />
                        Aprobar
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Inline Edit User & Vehicle Docs Form */}
              {editModeOpen && (
                <UserDetailEditor
                  user={selectedDriver}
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
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
