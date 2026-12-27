import React, { useEffect, useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ImageOff,
  Loader2,
  Maximize2,
  RotateCw,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  DocumentPhotoCategory,
  MoxiUser,
  UserDocumentPhoto,
} from '../types/moxi';

export const PRESET_REJECTION_REASONS = [
  'Licencia de conducción vencida o ilegible',
  'SOAT no vigente o número de póliza borroso',
  'Tarjeta de propiedad no coincide con la placa registrada',
  'Fotografía del vehículo con baja iluminación o placa oculta',
  'Selfie o documento de identidad borroso / incompleto',
];

interface GalleryCard {
  id: string;
  category: DocumentPhotoCategory;
  categoryLabel: string;
  title: string;
  subtitle: string;
  url: string | null;
  fieldHint?: string;
}

interface UserDocumentsGalleryProps {
  user: MoxiUser;
  showMissingDriverSlots?: boolean;
  onApprove?: () => Promise<void> | void;
  onRejectWithReason?: (reason: string) => Promise<void> | void;
  actionLoading?: 'approve' | 'reject' | null;
  columnsClassName?: string;
}

const CATEGORY_LABELS: Record<DocumentPhotoCategory, string> = {
  perfil: 'Perfil / Selfie',
  vehiculo: 'Vehículo y Placa',
  licencia: 'Licencia de Conducción',
  tarjeta_propiedad: 'Tarjeta / Matrícula',
  soat: 'SOAT / Seguro',
  identidad: 'Cédula / Identidad',
  otro: 'Documento Adicional',
};

export function buildUserGalleryCards(
  user: MoxiUser,
  showMissingDriverSlots: boolean
): GalleryCard[] {
  const cards: GalleryCard[] = [];
  const seenUrls = new Set<string>();

  const pushPhoto = (photo: UserDocumentPhoto) => {
    const clean = photo.url.trim();
    if (!clean || seenUrls.has(clean)) return;
    seenUrls.add(clean);
    cards.push({
      id: photo.id,
      category: photo.category,
      categoryLabel: CATEGORY_LABELS[photo.category],
      title: photo.label,
      subtitle: photo.subtitle,
      url: clean,
      fieldHint: `${photo.sourceTable}.${photo.fieldKey}`,
    });
  };

  user.documentos_galeria.forEach(pushPhoto);

  // Fallback check on explicit typed fields in case any were populated directly
  const explicitFallbacks: Array<{
    url: string | null;
    category: DocumentPhotoCategory;
    title: string;
    subtitle: string;
    fieldKey: string;
  }> = [
    {
      url: user.avatar_url,
      category: 'perfil',
      title: 'Foto de perfil',
      subtitle: 'Imagen principal de la cuenta',
      fieldKey: 'avatar_url',
    },
    {
      url: user.selfie_url,
      category: 'perfil',
      title: 'Selfie de verificación',
      subtitle: 'Identidad facial registrada',
      fieldKey: 'selfie_url',
    },
    {
      url: user.vehiculo_url,
      category: 'vehiculo',
      title: 'Foto del vehículo / moto y placa',
      subtitle: 'Vista exterior y matrícula',
      fieldKey: 'vehiculo_url',
    },
    {
      url: user.licencia_url,
      category: 'licencia',
      title: 'Licencia de conducción (Frente)',
      subtitle: 'Categoría y vigencia',
      fieldKey: 'licencia_url',
    },
    {
      url: user.licencia_reverso_url,
      category: 'licencia',
      title: 'Licencia de conducción (Respaldo)',
      subtitle: 'Restricciones al respaldo',
      fieldKey: 'licencia_reverso_url',
    },
    {
      url: user.tarjeta_propiedad_url,
      category: 'tarjeta_propiedad',
      title: 'Tarjeta de propiedad / Matrícula',
      subtitle: 'Datos del vehículo y propietario',
      fieldKey: 'tarjeta_propiedad_url',
    },
    {
      url: user.soat_url,
      category: 'soat',
      title: 'Póliza SOAT / Seguro',
      subtitle: 'Vigencia y cobertura',
      fieldKey: 'soat_url',
    },
    {
      url: user.cedula_url,
      category: 'identidad',
      title: 'Cédula / Documento de identidad',
      subtitle: 'Documento oficial del usuario',
      fieldKey: 'cedula_url',
    },
  ];

  for (const item of explicitFallbacks) {
    if (item.url && !seenUrls.has(item.url.trim())) {
      seenUrls.add(item.url.trim());
      cards.push({
        id: `explicit-${item.fieldKey}`,
        category: item.category,
        categoryLabel: CATEGORY_LABELS[item.category],
        title: item.title,
        subtitle: item.subtitle,
        url: item.url.trim(),
        fieldHint: item.fieldKey,
      });
    }
  }

  // Ensure key verification placeholders appear when reviewing a driver (or requested)
  if (showMissingDriverSlots) {
    const hasCategory = (cat: DocumentPhotoCategory) =>
      cards.some((c) => c.category === cat);

    if (!hasCategory('perfil')) {
      cards.push({
        id: 'missing-perfil',
        category: 'perfil',
        categoryLabel: CATEGORY_LABELS.perfil,
        title: 'Foto de perfil / Selfie de verificación',
        subtitle: 'Identidad facial registrada',
        url: null,
      });
    }
    if (!hasCategory('vehiculo')) {
      cards.push({
        id: 'missing-vehiculo',
        category: 'vehiculo',
        categoryLabel: CATEGORY_LABELS.vehiculo,
        title: 'Foto del vehículo / moto y placa',
        subtitle: 'Vista exterior y placa visible',
        url: null,
      });
    }
    if (!hasCategory('licencia')) {
      cards.push({
        id: 'missing-licencia',
        category: 'licencia',
        categoryLabel: CATEGORY_LABELS.licencia,
        title: 'Licencia de conducción (Frente y respaldo)',
        subtitle: 'Categoría vigente y respaldo',
        url: null,
      });
    }
    if (!hasCategory('tarjeta_propiedad')) {
      cards.push({
        id: 'missing-tarjeta',
        category: 'tarjeta_propiedad',
        categoryLabel: CATEGORY_LABELS.tarjeta_propiedad,
        title: 'Tarjeta de propiedad / Matrícula',
        subtitle: 'Datos del vehículo y propietario',
        url: null,
      });
    }
    if (!hasCategory('soat')) {
      cards.push({
        id: 'missing-soat',
        category: 'soat',
        categoryLabel: CATEGORY_LABELS.soat,
        title: 'Póliza SOAT / Seguro',
        subtitle: 'Vigencia y placa verificable',
        url: null,
      });
    }
    if (!hasCategory('identidad')) {
      cards.push({
        id: 'missing-identidad',
        category: 'identidad',
        categoryLabel: CATEGORY_LABELS.identidad,
        title: 'Cédula / Documento de identidad',
        subtitle: 'Documento oficial del titular',
        url: null,
      });
    }
  }

  const order: Record<DocumentPhotoCategory, number> = {
    perfil: 0,
    vehiculo: 1,
    licencia: 2,
    tarjeta_propiedad: 3,
    soat: 4,
    identidad: 5,
    otro: 6,
  };

  return cards.sort((a, b) => order[a.category] - order[b.category]);
}

export const UserDocumentsGallery: React.FC<UserDocumentsGalleryProps> = ({
  user,
  showMissingDriverSlots = false,
  onApprove,
  onRejectWithReason,
  actionLoading = null,
  columnsClassName = 'grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3',
}) => {
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [lightboxRejectOpen, setLightboxRejectOpen] = useState(false);
  const [lightboxReason, setLightboxReason] = useState('');

  const cards = useMemo(
    () => buildUserGalleryCards(user, showMissingDriverSlots),
    [user, showMissingDriverSlots]
  );

  const availablePhotos = useMemo(
    () =>
      cards.filter((c) => {
        const cacheKey = `${user.id}-${c.id}-${c.url || ''}`;
        return Boolean(c.url) && !brokenImages[cacheKey];
      }),
    [cards, user.id, brokenImages]
  );

  const activeLightboxPhoto =
    lightboxIndex !== null && availablePhotos[lightboxIndex]
      ? availablePhotos[lightboxIndex]
      : null;

  useEffect(() => {
    setLightboxIndex(null);
    setLightboxRejectOpen(false);
    setLightboxReason('');
    setZoom(1);
    setRotation(0);
  }, [user.id]);

  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
      } else if (e.key === 'ArrowRight' && availablePhotos.length > 1) {
        setZoom(1);
        setRotation(0);
        setLightboxIndex((prev) =>
          prev === null ? 0 : (prev + 1) % availablePhotos.length
        );
      } else if (e.key === 'ArrowLeft' && availablePhotos.length > 1) {
        setZoom(1);
        setRotation(0);
        setLightboxIndex((prev) =>
          prev === null
            ? 0
            : (prev - 1 + availablePhotos.length) % availablePhotos.length
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, availablePhotos.length]);

  const openLightbox = (cardId: string) => {
    const idx = availablePhotos.findIndex((p) => p.id === cardId);
    if (idx === -1) return;
    setZoom(1);
    setRotation(0);
    setLightboxRejectOpen(false);
    setLightboxIndex(idx);
  };

  const handleLightboxRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRejectWithReason || !lightboxReason.trim()) return;
    await onRejectWithReason(lightboxReason.trim());
    setLightboxRejectOpen(false);
    setLightboxReason('');
    setLightboxIndex(null);
  };

  const handleLightboxApprove = async () => {
    if (!onApprove) return;
    await onApprove();
    setLightboxIndex(null);
  };

  if (cards.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/15 bg-[#0B1120] px-6 py-10 text-center">
        <Camera className="h-8 w-8 text-[#475569]" />
        <p className="mt-3 text-sm font-medium text-white">
          Sin fotografías ni documentos cargados
        </p>
        <p className="mt-1 max-w-md text-xs text-[#94A3B8]">
          Este usuario no tiene enlaces de imagen registrados en la tabla{' '}
          <span className="font-mono text-[#CBD5E1]">usuarios</span> ni en
          tablas de documentos asociadas.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className={`grid ${columnsClassName}`}>
        {cards.map((card) => {
          const cacheKey = `${user.id}-${card.id}-${card.url || ''}`;
          const isMissingOrBroken =
            !card.url || Boolean(brokenImages[cacheKey]);

          return (
            <div
              key={card.id}
              className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#0B1120]"
            >
              <div className="flex items-start justify-between gap-2 border-b border-white/10 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold tracking-wide text-[#FACC15] uppercase">
                    {card.categoryLabel}
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-white truncate">
                    {card.title}
                  </p>
                  <p className="text-xs text-[#94A3B8] truncate">
                    {card.subtitle}
                  </p>
                </div>

                {!isMissingOrBroken && (
                  <button
                    type="button"
                    onClick={() => openLightbox(card.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#151E32] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer whitespace-nowrap"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                    Ampliar
                  </button>
                )}
              </div>

              <div className="relative h-56 w-full bg-[#090E1A]">
                {!isMissingOrBroken && card.url ? (
                  <button
                    type="button"
                    onClick={() => openLightbox(card.id)}
                    className="group relative h-full w-full cursor-zoom-in overflow-hidden"
                  >
                    <img
                      src={card.url}
                      alt={`${card.title} de ${user.nombre}`}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setBrokenImages((prev) => ({
                          ...prev,
                          [cacheKey]: true,
                        }))
                      }
                      className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  </button>
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center px-5 text-center">
                    <ImageOff className="h-7 w-7 text-[#475569]" />
                    <p className="mt-2 text-xs font-medium text-[#94A3B8]">
                      {card.url
                        ? 'No se pudo cargar la imagen del documento'
                        : 'Archivo no adjuntado aún'}
                    </p>
                  </div>
                )}
              </div>

              {card.fieldHint && (
                <div className="border-t border-white/[0.06] bg-[#0D1424] px-3.5 py-1.5 text-[10px] font-mono text-[#64748B] truncate">
                  Campo: {card.fieldHint}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Full-Screen Zoomable Lightbox with Direct Approve / Reject Actions */}
      {activeLightboxPhoto && lightboxIndex !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Inspección de ${activeLightboxPhoto.title}`}
          className="fixed inset-0 z-50 flex flex-col bg-[#0B1120]/96 backdrop-blur-sm"
        >
          {/* Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-[#151E32] px-6 py-4">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FACC15]">
                {activeLightboxPhoto.categoryLabel} · Foto {lightboxIndex + 1}{' '}
                de {availablePhotos.length}
              </p>
              <h4 className="text-base font-bold text-white truncate">
                {activeLightboxPhoto.title} — {user.nombre}
              </h4>
              <p className="text-xs text-[#94A3B8]">
                {user.vehiculo_placa !== 'Sin placa'
                  ? `Placa ${user.vehiculo_placa} · `
                  : ''}
                {activeLightboxPhoto.subtitle}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onRejectWithReason && (
                <button
                  type="button"
                  onClick={() => setLightboxRejectOpen((prev) => !prev)}
                  disabled={actionLoading !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Rechazar
                </button>
              )}

              {onApprove && (
                <button
                  type="button"
                  onClick={() => void handleLightboxApprove()}
                  disabled={actionLoading !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-[#0B1120] transition hover:bg-emerald-400 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {actionLoading === 'approve' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Aprobar
                </button>
              )}

              <div className="mx-1 h-5 w-px bg-white/10" />

              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <ZoomOut className="h-3.5 w-3.5" />
                Alejar
              </button>
              <span className="font-mono text-xs text-[#CBD5E1] px-1.5 tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3.5, z + 0.25))}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <ZoomIn className="h-3.5 w-3.5" />
                Acercar
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Rotar 90°
              </button>

              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                className="ml-1 inline-flex items-center gap-1 rounded-lg bg-[#FACC15] px-3.5 py-1.5 text-xs font-semibold text-[#0B1120] hover:bg-[#FDE047] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Cerrar
              </button>
            </div>
          </div>

          {/* Inline Reject Form inside Lightbox */}
          {lightboxRejectOpen && onRejectWithReason && (
            <form
              onSubmit={(e) => void handleLightboxRejectSubmit(e)}
              className="border-b border-red-500/30 bg-[#151E32] px-6 py-4 space-y-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                {PRESET_REJECTION_REASONS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setLightboxReason(preset)}
                    className="rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1 text-xs text-[#CBD5E1] hover:border-red-400/50 hover:text-white cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  required
                  value={lightboxReason}
                  onChange={(e) => setLightboxReason(e.target.value)}
                  placeholder="Escribe el motivo del rechazo para este documento..."
                  className="flex-1 min-w-[260px] rounded-lg border border-white/10 bg-[#0B1120] px-3.5 py-2 text-sm text-white placeholder-[#64748B] outline-none focus:border-red-400"
                />
                <button
                  type="submit"
                  disabled={actionLoading === 'reject' || !lightboxReason.trim()}
                  className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading === 'reject' ? (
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

          {/* Main Zoomable Image Canvas with Prev/Next */}
          <div className="relative flex-1 overflow-auto flex items-center justify-center p-8">
            {availablePhotos.length > 1 && (
              <button
                type="button"
                aria-label="Foto anterior"
                onClick={() => {
                  setZoom(1);
                  setRotation(0);
                  setLightboxIndex(
                    (lightboxIndex - 1 + availablePhotos.length) %
                      availablePhotos.length
                  );
                }}
                className="fixed left-5 top-1/2 z-10 -translate-y-1/2 rounded-xl border border-white/15 bg-[#151E32]/90 p-3 text-white shadow-xl hover:border-[#FACC15] hover:text-[#FACC15] cursor-pointer"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}

            {activeLightboxPhoto.url && (
              <img
                src={activeLightboxPhoto.url}
                alt={activeLightboxPhoto.title}
                referrerPolicy="no-referrer"
                style={{
                  transform: `scale(${zoom}) rotate(${rotation}deg)`,
                  transition: 'transform 150ms cubic-bezier(0.16, 1, 0.3, 1)',
                }}
                className="max-h-[72vh] max-w-full object-contain rounded-lg"
              />
            )}

            {availablePhotos.length > 1 && (
              <button
                type="button"
                aria-label="Foto siguiente"
                onClick={() => {
                  setZoom(1);
                  setRotation(0);
                  setLightboxIndex((lightboxIndex + 1) % availablePhotos.length);
                }}
                className="fixed right-5 top-1/2 z-10 -translate-y-1/2 rounded-xl border border-white/15 bg-[#151E32]/90 p-3 text-white shadow-xl hover:border-[#FACC15] hover:text-[#FACC15] cursor-pointer"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            )}
          </div>

          {/* Bottom Filmstrip */}
          {availablePhotos.length > 1 && (
            <div className="flex items-center gap-3 overflow-x-auto border-t border-white/10 bg-[#151E32] px-6 py-3">
              {availablePhotos.map((photo, idx) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setRotation(0);
                    setLightboxIndex(idx);
                  }}
                  className={`flex shrink-0 items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer ${
                    idx === lightboxIndex
                      ? 'border-[#FACC15] bg-[#FACC15]/10'
                      : 'border-white/10 bg-[#0B1120] hover:border-white/25'
                  }`}
                >
                  {photo.url && (
                    <img
                      src={photo.url}
                      alt={photo.title}
                      referrerPolicy="no-referrer"
                      className="h-9 w-12 rounded object-cover bg-[#090E1A]"
                    />
                  )}
                  <div className="max-w-[150px]">
                    <p className="text-[11px] font-semibold text-white truncate">
                      {photo.title}
                    </p>
                    <p className="text-[10px] text-[#94A3B8] truncate">
                      {photo.categoryLabel}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
};
