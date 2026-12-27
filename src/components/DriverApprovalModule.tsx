import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Car,
  CheckCircle2,
  FileText,
  ImageOff,
  Loader2,
  Maximize2,
  RotateCw,
  Search,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { approveDriverAccount, rejectDriverAccount } from '../lib/moxiService';
import type { MoxiUser, VerificationStatus } from '../types/moxi';

interface DriverApprovalModuleProps {
  users: MoxiUser[];
  loading: boolean;
  onDriverUpdated: (driverId: string, patch: Partial<MoxiUser>) => void;
}

type StatusFilter = 'pendiente' | 'aprobado' | 'rechazado' | 'all';

interface DocumentSlot {
  key: 'licencia' | 'soat' | 'tarjeta' | 'vehiculo';
  title: string;
  subtitle: string;
  url: string | null;
}

const PRESET_REJECTION_REASONS = [
  'Licencia de conducción vencida o ilegible',
  'SOAT no vigente o número de póliza borroso',
  'Tarjeta de propiedad no coincide con la placa registrada',
  'Fotografía del vehículo con baja iluminación o placa oculta',
];

export const DriverApprovalModule: React.FC<DriverApprovalModuleProps> = ({
  users,
  loading,
  onDriverUpdated,
}) => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pendiente');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [activeDocKey, setActiveDocKey] = useState<DocumentSlot['key']>('licencia');
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const [rejectComposerOpen, setRejectComposerOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionLoading, setActionLoading] = useState<'approve' | 'reject' | null>(
    null
  );
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const drivers = useMemo(
    () => users.filter((u) => u.rol === 'conductor'),
    [users]
  );

  const counts = useMemo(() => {
    const c = { pendiente: 0, aprobado: 0, rechazado: 0 };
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
        d.telefono.toLowerCase().includes(q)
      );
    });
  }, [drivers, statusFilter, searchQuery]);

  const selectedDriver = useMemo(() => {
    if (filteredDrivers.length === 0) return null;
    const found = filteredDrivers.find((d) => d.id === selectedDriverId);
    return found || filteredDrivers[0];
  }, [filteredDrivers, selectedDriverId]);

  const documentSlots: DocumentSlot[] = useMemo(() => {
    if (!selectedDriver) return [];
    return [
      {
        key: 'licencia',
        title: 'Licencia de Conducción',
        subtitle: 'Frente y categoría vigente',
        url: selectedDriver.licencia_url,
      },
      {
        key: 'soat',
        title: 'Póliza SOAT',
        subtitle: 'Vigencia y placa verificable',
        url: selectedDriver.soat_url,
      },
      {
        key: 'tarjeta',
        title: 'Tarjeta de Propiedad',
        subtitle: 'Datos del vehículo y propietario',
        url: selectedDriver.tarjeta_propiedad_url,
      },
      {
        key: 'vehiculo',
        title: 'Fotografía del Vehículo',
        subtitle: 'Vista exterior y placa visible',
        url: selectedDriver.vehiculo_url,
      },
    ];
  }, [selectedDriver]);

  const activeDoc =
    documentSlots.find((s) => s.key === activeDocKey) || documentSlots[0] || null;

  const openLightboxFor = (key: DocumentSlot['key']) => {
    setActiveDocKey(key);
    setZoom(1);
    setRotation(0);
    setLightboxOpen(true);
  };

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
        text: `${selectedDriver.nombre} ha sido aprobado para operar en Moxi.`,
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

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriver) return;
    if (!rejectionReason.trim()) {
      setFeedback({
        type: 'error',
        text: 'Escribe o selecciona un motivo claro antes de rechazar.',
      });
      return;
    }

    setFeedback(null);
    setActionLoading('reject');
    try {
      await rejectDriverAccount(selectedDriver.id, rejectionReason.trim());
      onDriverUpdated(selectedDriver.id, {
        estado_verificacion: 'rechazado',
        motivo_rechazo: rejectionReason.trim(),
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
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-white">
          Aprobación de Conductores y Documentos
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Inspección en alta resolución de licencia, SOAT, tarjeta de propiedad
          y vehículo para habilitar conductores.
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

      {/* Split View */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[360px_1fr] items-start">
        {/* Left Column: Drivers Queue */}
        <div className="flex h-[680px] flex-col overflow-hidden rounded-xl border border-white/10 bg-[#151E32]">
          <div className="space-y-3 border-b border-white/10 p-4">
            <div className="grid grid-cols-4 gap-1 rounded-lg border border-white/10 bg-[#0B1120] p-1">
              {(
                [
                  { id: 'pendiente', label: `Pend. (${counts.pendiente})` },
                  { id: 'aprobado', label: `Aprob. (${counts.aprobado})` },
                  { id: 'rechazado', label: `Rech. (${counts.rechazado})` },
                  { id: 'all', label: 'Todos' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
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
                placeholder="Buscar conductor o placa..."
                className="w-full rounded-lg border border-white/10 bg-[#0B1120] py-2 pl-9 pr-3 text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
            {loading && drivers.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#94A3B8]">
                Cargando solicitudes...
              </div>
            ) : filteredDrivers.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                <FileText className="h-8 w-8 text-[#475569]" />
                <p className="mt-3 text-sm font-medium text-white">
                  Sin conductores en esta bandeja
                </p>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  Cambia el filtro superior para consultar otros estados de
                  verificación.
                </p>
              </div>
            ) : (
              filteredDrivers.map((driver) => {
                const isSelected = selectedDriver?.id === driver.id;
                const statusInfo = getStatusLabel(driver.estado_verificacion);
                return (
                  <button
                    key={driver.id}
                    type="button"
                    onClick={() => {
                      setSelectedDriverId(driver.id);
                      setRejectComposerOpen(false);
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
                    <p className="mt-1 text-xs text-[#94A3B8] truncate">
                      {driver.vehiculo_marca} {driver.vehiculo_modelo} · Placa{' '}
                      <span className="font-mono text-[#CBD5E1]">
                        {driver.vehiculo_placa}
                      </span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#64748B] truncate">
                      {driver.email} · {driver.telefono}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Large Document Inspector */}
        <div className="rounded-xl border border-white/10 bg-[#151E32] p-6">
          {!selectedDriver ? (
            <div className="flex h-[630px] flex-col items-center justify-center text-center">
              <Car className="h-10 w-10 text-[#475569]" />
              <p className="mt-3 text-base font-semibold text-white">
                Selecciona un conductor para revisar su expediente
              </p>
              <p className="mt-1 text-sm text-[#94A3B8]">
                Las cuatro fotografías reglamentarias se mostrarán en formato
                ampliado.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Driver Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
                <div className="space-y-1">
                  <div className="flex items-center gap-3">
                    <h3 className="text-xl font-bold text-white">
                      {selectedDriver.nombre}
                    </h3>
                    <span
                      className={`text-xs font-semibold ${
                        getStatusLabel(selectedDriver.estado_verificacion).color
                      }`}
                    >
                      · {getStatusLabel(selectedDriver.estado_verificacion).text}
                    </span>
                  </div>
                  <p className="text-xs text-[#94A3B8]">
                    {selectedDriver.email || 'Sin correo'} ·{' '}
                    {selectedDriver.telefono} · Vehículo:{' '}
                    <span className="text-[#E2E8F0]">
                      {selectedDriver.vehiculo_marca || 'Marca N/D'}{' '}
                      {selectedDriver.vehiculo_modelo}
                      {selectedDriver.vehiculo_color
                        ? ` (${selectedDriver.vehiculo_color})`
                        : ''}
                    </span>{' '}
                    · Placa{' '}
                    <span className="font-mono font-semibold text-[#FACC15]">
                      {selectedDriver.vehiculo_placa}
                    </span>
                  </p>
                  {selectedDriver.motivo_rechazo && (
                    <p className="pt-1 text-xs text-red-300">
                      Motivo de rechazo anterior:{' '}
                      <span className="font-medium">
                        {selectedDriver.motivo_rechazo}
                      </span>
                    </p>
                  )}
                </div>

                {/* Quick Decision Buttons */}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setRejectComposerOpen((prev) => !prev)}
                    disabled={actionLoading !== null}
                    className="inline-flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    <XCircle className="h-4 w-4" />
                    Rechazar con motivo
                  </button>

                  <button
                    type="button"
                    onClick={handleApprove}
                    disabled={actionLoading !== null}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#FACC15] px-5 py-2.5 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {actionLoading === 'approve' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Aprobando...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="h-4 w-4" />
                        Aprobar conductor
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Inline Rejection Reason Form */}
              {rejectComposerOpen && (
                <form
                  onSubmit={handleReject}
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

              {/* 4 Large Document Cards Grid */}
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {documentSlots.map((slot) => {
                  const cacheKey = `${selectedDriver.id}-${slot.key}-${slot.url || ''}`;
                  const isMissingOrBroken =
                    !slot.url || Boolean(brokenImages[cacheKey]);

                  return (
                    <div
                      key={slot.key}
                      className="overflow-hidden rounded-xl border border-white/10 bg-[#0B1120]"
                    >
                      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
                        <div>
                          <p className="text-sm font-semibold text-white">
                            {slot.title}
                          </p>
                          <p className="text-xs text-[#94A3B8]">
                            {slot.subtitle}
                          </p>
                        </div>
                        {!isMissingOrBroken && (
                          <button
                            type="button"
                            onClick={() => openLightboxFor(slot.key)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#151E32] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer whitespace-nowrap"
                          >
                            <Maximize2 className="h-3.5 w-3.5" />
                            Ampliar
                          </button>
                        )}
                      </div>

                      <div className="relative h-64 w-full bg-[#090E1A]">
                        {!isMissingOrBroken && slot.url ? (
                          <button
                            type="button"
                            onClick={() => openLightboxFor(slot.key)}
                            className="group relative h-full w-full cursor-zoom-in overflow-hidden"
                          >
                            <img
                              src={slot.url}
                              alt={`${slot.title} de ${selectedDriver.nombre}`}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenImages((prev) => ({
                                  ...prev,
                                  [cacheKey]: true,
                                }))
                              }
                              className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                            />
                          </button>
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
                            <ImageOff className="h-8 w-8 text-[#475569]" />
                            <p className="mt-2.5 text-xs font-medium text-[#94A3B8]">
                              {slot.url
                                ? 'No se pudo cargar la imagen del documento'
                                : 'Documento no adjuntado por el conductor'}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* High-Resolution Zoomable Lightbox Modal */}
      {lightboxOpen && activeDoc && selectedDriver && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Inspección de ${activeDoc.title}`}
          className="fixed inset-0 z-50 flex flex-col bg-[#0B1120]/95 backdrop-blur-sm"
        >
          <div className="flex items-center justify-between border-b border-white/10 bg-[#151E32] px-6 py-4">
            <div>
              <h4 className="text-base font-bold text-white">
                {activeDoc.title} — {selectedDriver.nombre}
              </h4>
              <p className="text-xs text-[#94A3B8]">
                Placa {selectedDriver.vehiculo_placa} · {activeDoc.subtitle}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-3 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <ZoomOut className="h-3.5 w-3.5" />
                Alejar
              </button>
              <span className="font-mono text-xs text-[#CBD5E1] px-2 tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-3 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <ZoomIn className="h-3.5 w-3.5" />
                Acercar
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-3 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Rotar 90°
              </button>
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                className="ml-2 inline-flex items-center gap-1 rounded-lg bg-[#FACC15] px-3.5 py-1.5 text-xs font-semibold text-[#0B1120] hover:bg-[#FDE047] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Cerrar
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-auto flex items-center justify-center p-8">
            {activeDoc.url ? (
              <img
                src={activeDoc.url}
                alt={activeDoc.title}
                referrerPolicy="no-referrer"
                style={{
                  transform: `scale(${zoom}) rotate(${rotation}deg)`,
                  transition: 'transform 150ms cubic-bezier(0.16, 1, 0.3, 1)',
                }}
                className="max-h-[78vh] max-w-full object-contain rounded-lg"
              />
            ) : (
              <p className="text-sm text-[#94A3B8]">Imagen no disponible</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
