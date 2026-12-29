import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  FolderOpen,
  ImageOff,
  Loader2,
  Maximize2,
  RotateCw,
  Save,
  Upload,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  canonicalizePhotoIdentity,
  extractKycStoragePath,
  listAllUserStorageFiles,
  resolveKycPhotoUrl,
  resolveUserStorageKycFiles,
  updateDriverLicenseExpiry,
  updateIndividualDocumentStatus,
  uploadDriverPlatePhoto,
  type ExtraStorageFile,
  type ResolvedCanonicalKycFile,
} from '../lib/moxiService';
import type {
  DocumentPhotoCategory,
  DocumentPhotoStatus,
  KycDocumentSlotKey,
  MoxiUser,
  UserDocumentPhoto,
} from '../types/moxi';
import { DriverVehicleCategories } from './DriverVehicleCategories';

export const PRESET_REJECTION_REASONS = [
  'Licencia de conducción vencida o ilegible',
  'SOAT no vigente o número de póliza borroso',
  'Tarjeta de propiedad no coincide con la placa registrada',
  'Fotografía del vehículo con baja iluminación o placa oculta',
  'Selfie o documento de identidad borroso / incompleto',
];

export interface GalleryCard {
  id: string;
  fieldKey: string;
  sourceTable: string;
  category: DocumentPhotoCategory;
  slotKey: KycDocumentSlotKey;
  categoryLabel: string;
  title: string;
  subtitle: string;
  url: string | null;
  rawPath: string | null;
  estado: DocumentPhotoStatus;
  motivo_rechazo?: string | null;
  fieldHint?: string;
}

export type GalleryMode = 'conductor' | 'pasajero';

interface UserDocumentsGalleryProps {
  user: MoxiUser;
  mode?: GalleryMode;
  showMissingDriverSlots?: boolean;
  onApprove?: () => Promise<void> | void;
  onRejectWithReason?: (reason: string) => Promise<void> | void;
  onUserPatched?: (userId: string, patch: Partial<MoxiUser>) => void;
  actionLoading?: 'approve' | 'reject' | null;
  columnsClassName?: string;
  statusResetKey?: number;
}

const CATEGORY_LABELS: Record<DocumentPhotoCategory, string> = {
  perfil: 'Perfil / Selfie',
  vehiculo: 'Vehículo y Placa',
  licencia: 'Licencia de Conducción',
  tarjeta_propiedad: 'Tarjeta / Licencia de Tránsito',
  soat: 'SOAT / Seguro',
  identidad: 'Cédula / Identidad',
  otro: 'Documento Adicional',
};

const SLOT_ORDER: Record<KycDocumentSlotKey, number> = {
  avatar: 0,
  selfie: 1,
  cedula_frente: 2,
  cedula_reverso: 3,
  licencia_frente: 4,
  licencia_reverso: 5,
  tarjeta_propiedad: 6,
  soat: 7,
  placa: 8,
  vehiculo: 9,
  otro: 10,
};

const PERSONAL_IDENTITY_ALLOWED_SLOTS = new Set<KycDocumentSlotKey>([
  'avatar',
  'selfie',
  'cedula_frente',
  'cedula_reverso',
]);

const PERSONAL_CORE_SLOTS: Array<{
  slotKey: KycDocumentSlotKey;
  category: DocumentPhotoCategory;
  title: string;
  subtitle: string;
}> = [
  {
    slotKey: 'avatar',
    category: 'perfil',
    title: 'Selfie de perfil',
    subtitle: 'Foto de perfil en vivo (profile_live.jpg)',
  },
  {
    slotKey: 'cedula_frente',
    category: 'identidad',
    title: 'Cédula (Frente)',
    subtitle: 'Anverso del documento (cedula_front.jpg)',
  },
  {
    slotKey: 'cedula_reverso',
    category: 'identidad',
    title: 'Cédula (Reverso)',
    subtitle: 'Reverso / código de barras (cedula_back.jpg)',
  },
  {
    slotKey: 'selfie',
    category: 'perfil',
    title: 'Selfie sosteniendo cédula',
    subtitle: 'Rostro sosteniendo documento de identidad',
  },
];

export function evaluateDateValidity(
  expiryDate: string | null | undefined,
  kind: 'licencia' | 'soat' | 'tecnomecanica' = 'licencia'
): {
  state: 'vigente' | 'vencida' | 'sin_fecha';
  label: string;
  detail: string;
  badgeClass: string;
} {
  const clean = (expiryDate || '').trim();
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) {
    return {
      state: 'sin_fecha',
      label: 'Sin fecha registrada',
      detail: 'Asigna la fecha de vencimiento para validar vigencia',
      badgeClass: 'border-white/15 bg-white/5 text-[#CBD5E1]',
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const expiryLocal = new Date(year, month - 1, day);
  expiryLocal.setHours(0, 0, 0, 0);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const diffDays = Math.round(
    (expiryLocal.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffDays < 0) {
    const overdue = Math.abs(diffDays);
    const label =
      kind === 'soat'
        ? 'Vencido / Requiere renovación'
        : kind === 'tecnomecanica'
        ? 'Vencida / Requiere revisión técnica'
        : 'Vencida / Requiere renovación';
    return {
      state: 'vencida',
      label,
      detail:
        overdue === 1
          ? 'Venció hace 1 día'
          : `Venció hace ${overdue} días`,
      badgeClass: 'border-red-500/45 bg-red-500/15 text-red-300',
    };
  }

  const label =
    kind === 'soat'
      ? 'Vigente / Activo'
      : kind === 'tecnomecanica'
      ? 'Vigente / Aprobada'
      : 'Vigente / Activa';
  return {
    state: 'vigente',
    label,
    detail:
      diffDays === 0
        ? 'Vence hoy'
        : diffDays === 1
        ? 'Vence en 1 día'
        : `Vence en ${diffDays} días`,
    badgeClass: 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300',
  };
}

const SLOT_DIAGNOSTIC_PATTERNS: Record<KycDocumentSlotKey, RegExp> = {
  avatar: /(avatar|perfil|profile|photo_url|foto_usuario|^foto$)/i,
  selfie: /(selfie|rostro|face|biometr)/i,
  cedula_frente: /(cedula|dni|identidad|documento)(?!.*(reverso|respaldo|back))/i,
  cedula_reverso: /(cedula|dni|identidad|documento).*(reverso|respaldo|back|barras)/i,
  licencia_frente: /(licencia|license|pase|brevete)(?!.*(reverso|respaldo|back|transito|vence|vencimiento|vigencia|expir))/i,
  licencia_reverso: /(licencia|license|pase).*(reverso|respaldo|back)/i,
  tarjeta_propiedad: /(tarjeta|propiedad|matricula|licencia_transito|transito|runt)/i,
  soat: /(soat|seguro|poliza)/i,
  placa: /(placa|plate|vehiculo|vehicle|moto|carro|_(path|url)$)/i,
  vehiculo: /(vehiculo|vehicle|moto|carro)/i,
  otro: /url|foto|img/i,
};

function getSlotColumnDiagnostics(
  user: MoxiUser,
  slotKey: KycDocumentSlotKey
): string[] {
  const pattern = SLOT_DIAGNOSTIC_PATTERNS[slotKey];
  const entries: string[] = [];

  const inspectRow = (row: Record<string, unknown> | null | undefined, label: string) => {
    if (!row) return;
    for (const [key, val] of Object.entries(row)) {
      if (!pattern.test(key)) continue;
      if (val === null || val === undefined || val === '') {
        entries.push(`${label}.${key} = null`);
      } else if (typeof val === 'string') {
        entries.push(`${label}.${key} = "${val}"`);
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        entries.push(`${label}.${key} = ${String(val)}`);
      }
    }
  };

  inspectRow(user.raw_usuario, 'usuarios');
  const docs =
    user.raw_vehiculo_docs && user.raw_vehiculo_docs.length > 0
      ? user.raw_vehiculo_docs
      : user.raw_vehiculo_doc
      ? [user.raw_vehiculo_doc]
      : [];
  docs.forEach((doc, idx) => {
    const label = docs.length > 1 ? `vehiculos_documentos[${idx}]` : 'vehiculos_documentos';
    inspectRow(doc, label);
  });

  return Array.from(new Set(entries)).slice(0, 6);
}

export function getDocumentChecklistSummary(
  user: MoxiUser,
  mode: GalleryMode
): {
  uploadedCount: number;
  totalRequired: number;
  missingLabels: string[];
} {
  const uploadedCards = buildUserGalleryCards(user, false, mode);
  const vehicleDocs =
    mode === 'conductor'
      ? (user.vehiculos_registrados || []).flatMap((v) => v.documentos)
      : [];
  const hasSlot = (slot: KycDocumentSlotKey) => {
    if (uploadedCards.some((c) => c.slotKey === slot)) return true;
    if (user.documentos_galeria.some((d) => d.slotKey === slot)) return true;
    if (mode === 'conductor') {
      if (vehicleDocs.some((d) => d.slotKey === slot)) return true;
      if (
        slot === 'vehiculo' &&
        (Boolean(user.vehiculo_url) ||
          (user.vehiculos_registrados || []).some((v) => Boolean(v.vehiculo_url)))
      ) {
        return true;
      }
      if (
        slot === 'licencia_frente' &&
        (Boolean(user.licencia_url) ||
          (user.vehiculos_registrados || []).some((v) => Boolean(v.licencia_url)))
      ) {
        return true;
      }
      if (
        slot === 'soat' &&
        (Boolean(user.soat_url) ||
          (user.vehiculos_registrados || []).some((v) => Boolean(v.soat_url)))
      ) {
        return true;
      }
      if (
        slot === 'tarjeta_propiedad' &&
        (user.vehiculos_registrados || []).some((v) => Boolean(v.tarjeta_propiedad_url))
      ) {
        return true;
      }
      if (
        slot === 'placa' &&
        (user.vehiculos_registrados || []).some((v) => Boolean(v.placa_url))
      ) {
        return true;
      }
    }
    return false;
  };

  const checklist =
    mode === 'pasajero'
      ? [
          { slot: 'avatar' as const, label: 'Selfie de perfil', accepts: ['avatar'] as KycDocumentSlotKey[] },
          { slot: 'cedula_frente' as const, label: 'Cédula (Frente)', accepts: ['cedula_frente'] as KycDocumentSlotKey[] },
          { slot: 'cedula_reverso' as const, label: 'Cédula (Reverso)', accepts: ['cedula_reverso'] as KycDocumentSlotKey[] },
          { slot: 'selfie' as const, label: 'Selfie sosteniendo cédula', accepts: ['selfie'] as KycDocumentSlotKey[] },
        ]
      : [
          { slot: 'avatar' as const, label: 'Selfie de perfil', accepts: ['avatar'] as KycDocumentSlotKey[] },
          { slot: 'cedula_frente' as const, label: 'Cédula (Frente)', accepts: ['cedula_frente'] as KycDocumentSlotKey[] },
          { slot: 'cedula_reverso' as const, label: 'Cédula (Reverso)', accepts: ['cedula_reverso'] as KycDocumentSlotKey[] },
          { slot: 'selfie' as const, label: 'Selfie sosteniendo cédula', accepts: ['selfie'] as KycDocumentSlotKey[] },
          { slot: 'vehiculo' as const, label: 'Foto del vehículo / moto', accepts: ['vehiculo'] as KycDocumentSlotKey[] },
          { slot: 'placa' as const, label: 'Foto de placa en vivo', accepts: ['placa'] as KycDocumentSlotKey[] },
          { slot: 'tarjeta_propiedad' as const, label: 'Tarjeta / Licencia de tránsito', accepts: ['tarjeta_propiedad'] as KycDocumentSlotKey[] },
          { slot: 'soat' as const, label: 'SOAT / Seguro vigente', accepts: ['soat'] as KycDocumentSlotKey[] },
          { slot: 'licencia_frente' as const, label: 'Licencia de conducción', accepts: ['licencia_frente', 'licencia_reverso'] as KycDocumentSlotKey[] },
        ];

  const missingLabels: string[] = [];
  let uploadedCount = 0;

  for (const item of checklist) {
    const present = item.accepts.some((s) => hasSlot(s));
    if (present) {
      uploadedCount += 1;
    } else {
      missingLabels.push(item.label);
    }
  }

  return {
    uploadedCount,
    totalRequired: checklist.length,
    missingLabels,
  };
}

export function buildUserGalleryCards(
  user: MoxiUser,
  showMissingSlots: boolean,
  mode?: GalleryMode
): GalleryCard[] {
  const effectiveMode: GalleryMode =
    mode ?? (showMissingSlots ? 'conductor' : 'conductor');
  const byIdentity = new Map<string, GalleryCard>();

  const defaultStatus: DocumentPhotoStatus =
    user.estado_verificacion === 'aprobado'
      ? 'aprobado'
      : user.estado_verificacion === 'rechazado'
      ? 'rechazado'
      : 'pendiente';

  const registerCard = (card: GalleryCard) => {
    const idKey =
      canonicalizePhotoIdentity(card.rawPath || card.url || '') ||
      canonicalizePhotoIdentity(card.url || '');
    if (!idKey) return;

    const existing = byIdentity.get(idKey);
    if (!existing) {
      byIdentity.set(idKey, card);
      return;
    }

    // Prefer more specific slot label / vehiculos_documentos source when duplicate columns point to identical file
    const score = (c: GalleryCard) =>
      (c.slotKey !== 'otro' ? 4 : 0) +
      (c.sourceTable === 'vehiculos_documentos' ? 2 : 0) +
      (c.fieldKey.startsWith('explicit-') ? 0 : 1);

    if (score(card) > score(existing)) {
      byIdentity.set(idKey, card);
    }
  };

  const pushPhoto = (photo: UserDocumentPhoto) => {
    const rawKey = (photo.rawPath || photo.url).trim();
    if (!rawKey) return;
    registerCard({
      id: photo.id,
      fieldKey: photo.fieldKey,
      sourceTable: photo.sourceTable,
      category: photo.category,
      slotKey: photo.slotKey,
      categoryLabel: CATEGORY_LABELS[photo.category],
      title: photo.label,
      subtitle: photo.subtitle,
      url: photo.url.trim(),
      rawPath: rawKey,
      estado: photo.estado || defaultStatus,
      motivo_rechazo: photo.motivo_rechazo ?? null,
      fieldHint: `${photo.sourceTable}.${photo.fieldKey}`,
    });
  };

  user.documentos_galeria.forEach(pushPhoto);

  // Explicit typed field fallbacks (deduplicated strictly by canonical Storage path / URL)
  const explicitFallbacks: Array<{
    url: string | null;
    category: DocumentPhotoCategory;
    slotKey: KycDocumentSlotKey;
    title: string;
    subtitle: string;
    fieldKey: string;
  }> = [
    {
      url: user.avatar_url,
      category: 'perfil',
      slotKey: 'avatar',
      title: 'Foto de perfil en vivo',
      subtitle: 'Imagen principal de la cuenta',
      fieldKey: 'avatar_url',
    },
    {
      url: user.selfie_url,
      category: 'perfil',
      slotKey: 'selfie',
      title: 'Selfie con cédula',
      subtitle: 'Rostro sosteniendo documento de identidad',
      fieldKey: 'selfie_url',
    },
    {
      url: user.cedula_url,
      category: 'identidad',
      slotKey: 'cedula_frente',
      title: 'Cédula (Frente)',
      subtitle: 'Anverso del documento de identidad',
      fieldKey: 'cedula_url',
    },
    {
      url: user.cedula_reverso_url,
      category: 'identidad',
      slotKey: 'cedula_reverso',
      title: 'Cédula (Reverso)',
      subtitle: 'Reverso y código de barras legible',
      fieldKey: 'cedula_reverso_url',
    },
    {
      url: user.licencia_url,
      category: 'licencia',
      slotKey: 'licencia_frente',
      title: 'Licencia de conducción (Pase)',
      subtitle: 'Vigencia, categoría y número del pase',
      fieldKey: 'licencia_url',
    },
    {
      url: user.licencia_reverso_url,
      category: 'licencia',
      slotKey: 'licencia_reverso',
      title: 'Licencia de conducción (Respaldo)',
      subtitle: 'Restricciones al respaldo',
      fieldKey: 'licencia_reverso_url',
    },
    {
      url: user.tarjeta_propiedad_url,
      category: 'tarjeta_propiedad',
      slotKey: 'tarjeta_propiedad',
      title: 'Tarjeta / Licencia de tránsito',
      subtitle: 'Datos del vehículo y propietario',
      fieldKey: 'tarjeta_propiedad_url',
    },
    {
      url: user.soat_url,
      category: 'soat',
      slotKey: 'soat',
      title: 'Póliza SOAT / Seguro',
      subtitle: 'Vigencia y cobertura',
      fieldKey: 'soat_url',
    },
    {
      url: user.placa_url,
      category: 'vehiculo',
      slotKey: 'placa',
      title: 'Foto de placa en vivo',
      subtitle: 'Verificación visual de la matrícula',
      fieldKey: 'placa_url',
    },
    {
      url: user.vehiculo_url,
      category: 'vehiculo',
      slotKey: 'vehiculo',
      title: 'Foto del vehículo / moto',
      subtitle: 'Vista exterior del vehículo registrado',
      fieldKey: 'vehiculo_url',
    },
  ];

  for (const item of explicitFallbacks) {
    if (!item.url) continue;
    const trimmed = item.url.trim();
    if (!trimmed) continue;
    registerCard({
      id: `explicit-${item.fieldKey}`,
      fieldKey: item.fieldKey,
      sourceTable: user.has_vehiculo_doc ? 'vehiculos_documentos' : 'usuarios',
      category: item.category,
      slotKey: item.slotKey,
      categoryLabel: CATEGORY_LABELS[item.category],
      title: item.title,
      subtitle: item.subtitle,
      url: trimmed,
      rawPath: trimmed,
      estado: defaultStatus,
      motivo_rechazo: null,
      fieldHint: item.fieldKey,
    });
  }

  let cards = Array.from(byIdentity.values());

  // Top Personal Identity Block: strictly ONLY the 4 personal identity photos:
  // 1. Selfie de perfil (avatar / profile_live.jpg)
  // 2. Cédula Frente (cedula_front.jpg)
  // 3. Cédula Reverso (cedula_back.jpg)
  // 4. Selfie sosteniendo cédula (selfie_with_id.jpg / selfie.jpg)
  cards = cards.filter((c) => PERSONAL_IDENTITY_ALLOWED_SLOTS.has(c.slotKey));

  // Ensure title and subtitle are properly set
  cards = cards.map((c) => {
    if (c.slotKey === 'avatar') {
      return { ...c, title: 'Selfie de perfil', subtitle: c.subtitle || 'Foto de perfil en vivo (profile_live.jpg)' };
    }
    if (c.slotKey === 'selfie') {
      return { ...c, title: 'Selfie sosteniendo cédula', subtitle: c.subtitle || 'Rostro sosteniendo documento de identidad' };
    }
    if (c.slotKey === 'cedula_frente') {
      return { ...c, title: 'Cédula (Frente)', subtitle: c.subtitle || 'Anverso del documento (cedula_front.jpg)' };
    }
    if (c.slotKey === 'cedula_reverso') {
      return { ...c, title: 'Cédula (Reverso)', subtitle: c.subtitle || 'Reverso / código de barras (cedula_back.jpg)' };
    }
    return c;
  });

  // Always make sure all 4 personal core slots exist so the admin sees exactly 4 cards
  const hasSlot = (slotKey: KycDocumentSlotKey) =>
    cards.some((c) => c.slotKey === slotKey);

  for (const slot of PERSONAL_CORE_SLOTS) {
    if (!hasSlot(slot.slotKey)) {
      cards.push({
        id: `missing-${slot.slotKey}`,
        fieldKey: slot.slotKey,
        sourceTable: 'kyc-documentos',
        category: slot.category,
        slotKey: slot.slotKey,
        categoryLabel: CATEGORY_LABELS[slot.category],
        title: slot.title,
        subtitle: slot.subtitle,
        url: null,
        rawPath: null,
        estado: 'pendiente',
        motivo_rechazo: null,
      });
    }
  }

  return cards.sort((a, b) => SLOT_ORDER[a.slotKey] - SLOT_ORDER[b.slotKey]);
}

export const UserDocumentsGallery: React.FC<UserDocumentsGalleryProps> = ({
  user,
  mode,
  showMissingDriverSlots = false,
  onApprove,
  onRejectWithReason,
  onUserPatched,
  actionLoading = null,
  columnsClassName = 'grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3',
  statusResetKey = 0,
}) => {
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [signingIds, setSigningIds] = useState<Record<string, boolean>>({});
  const [retriedIds, setRetriedIds] = useState<Record<string, boolean>>({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const [photoStatuses, setPhotoStatuses] = useState<
    Record<string, { estado: DocumentPhotoStatus; motivo?: string | null }>
  >({});
  const [photoActionLoading, setPhotoActionLoading] = useState<string | null>(null);
  const [cardRejectOpenId, setCardRejectOpenId] = useState<string | null>(null);
  const [cardRejectReason, setCardRejectReason] = useState('');

  // License expiration state (editable directly inside the Licencia de conducción card)
  const [licenseExpiryInput, setLicenseExpiryInput] = useState(
    user.licencia_vencimiento || ''
  );
  const [savingLicenseExpiry, setSavingLicenseExpiry] = useState(false);

  const [photoFeedback, setPhotoFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [lightboxRejectOpen, setLightboxRejectOpen] = useState(false);
  const [lightboxReason, setLightboxReason] = useState('');

  const licenseValidity = useMemo(
    () => evaluateDateValidity(licenseExpiryInput || user.licencia_vencimiento, 'licencia'),
    [licenseExpiryInput, user.licencia_vencimiento]
  );

  const rawCards = useMemo(
    () => buildUserGalleryCards(user, showMissingDriverSlots, mode),
    [user, showMissingDriverSlots, mode]
  );

  // Direct signed-URL resolution for canonical files inside kyc-documentos/{userId}/
  const [storageKycFiles, setStorageKycFiles] = useState<
    Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>
  >({});
  const [uploadingPlatePhoto, setUploadingPlatePhoto] = useState(false);
  const plateFileInputRef = useRef<HTMLInputElement | null>(null);
  const signedCandidatesRef = useRef<Record<string, string>>({});

  // All storage files inside kyc-documentos/{userId}/ (including /moto, /carro, /taxi)
  const [allStorageFiles, setAllStorageFiles] = useState<ExtraStorageFile[]>([]);
  const [loadingExtraFiles, setLoadingExtraFiles] = useState(false);
  const [extraLightboxFile, setExtraLightboxFile] = useState<ExtraStorageFile | null>(null);
  const [extraZoom, setExtraZoom] = useState(1);
  const [extraRotation, setExtraRotation] = useState(0);

  // Reset transient state strictly when switching user
  useEffect(() => {
    signedCandidatesRef.current = {};
    setResolvedUrls({});
    setLightboxIndex(null);
    setLightboxRejectOpen(false);
    setLightboxReason('');
    setCardRejectOpenId(null);
    setCardRejectReason('');
    setPhotoFeedback(null);
    setZoom(1);
    setRotation(0);
    setPhotoStatuses({});
    setRetriedIds({});
    setBrokenImages({});
    setStorageKycFiles({});
    setAllStorageFiles([]);
    setExtraLightboxFile(null);
    setExtraZoom(1);
    setExtraRotation(0);
  }, [user.id]);

  useEffect(() => {
    setLicenseExpiryInput(user.licencia_vencimiento || '');
  }, [user.id, user.licencia_vencimiento]);

  // Clear local per-photo status overrides when the user undergoes a global status update (e.g. Aprobado completo)
  useEffect(() => {
    setPhotoStatuses({});
  }, [statusResetKey, user.estado_verificacion]);

  // Always resolve canonical Storage files (profile_live.jpg, cedula_front.jpg,
  // cedula_back.jpg, driver_license.jpg, property_card.jpg, plate_photo.jpg, vehicle_photo.jpg, selfie_with_id.jpg)
  // directly via createSignedUrl("{userId}/{nombre_archivo}", 3600)
  useEffect(() => {
    let active = true;
    void resolveUserStorageKycFiles(user)
      .then((found) => {
        if (!active) return;
        setStorageKycFiles(found);
      })
      .catch(() => {
        // Ignore transient Storage errors silently
      });

    return () => {
      active = false;
    };
  }, [user.id]);

  // Recursively list all files in kyc-documentos/{userId}/ so unassigned files can be shown
  useEffect(() => {
    let active = true;
    setLoadingExtraFiles(true);
    void listAllUserStorageFiles(user.id)
      .then((files) => {
        if (!active) return;
        setAllStorageFiles(files);
      })
      .catch(() => {
        if (!active) return;
        setAllStorageFiles([]);
      })
      .finally(() => {
        if (active) setLoadingExtraFiles(false);
      });

    return () => {
      active = false;
    };
  }, [user.id]);

  const handlePlateFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoFeedback(null);
    setUploadingPlatePhoto(true);
    try {
      const result = await uploadDriverPlatePhoto(user, file);
      setStorageKycFiles((prev) => ({
        ...prev,
        placa: {
          slotKey: 'placa',
          category: 'vehiculo',
          label: 'Foto de placa en vivo',
          subtitle: 'Verificación visual de la matrícula',
          filename: result.storagePath.split('/').pop() || 'plate_photo.jpg',
          storagePath: result.storagePath,
          url: result.signedUrl,
        },
      }));
      setBrokenImages((prev) => {
        const next = { ...prev };
        Object.keys(next).forEach((k) => {
          if (k.startsWith(`${user.id}-`) && k.includes('placa')) {
            delete next[k];
          }
        });
        return next;
      });
      if (onUserPatched) {
        onUserPatched(user.id, result.updatedUserPatch);
      }
      setPhotoFeedback({
        type: 'success',
        text:
          result.updatedTables.length > 0
            ? `Foto de placa subida y guardada en kyc-documentos y ${result.updatedTables.join(' y ')}.`
            : 'Foto de placa subida y actualizada correctamente.',
      });
    } catch (err) {
      setPhotoFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo subir la foto de placa.',
      });
    } finally {
      setUploadingPlatePhoto(false);
    }
  };

  // Sign any internal kyc-documentos storage paths automatically when opening expediente (guarded against re-signing loops)
  useEffect(() => {
    let active = true;
    const toSign = rawCards.filter((card) => {
      const candidate = card.rawPath || card.url || '';
      if (!candidate) return false;
      if (/^data:image\//i.test(candidate)) return false;
      if (!extractKycStoragePath(candidate)) return false;
      return signedCandidatesRef.current[card.id] !== candidate;
    });

    if (toSign.length === 0) return;

    const pendingFlags: Record<string, boolean> = {};
    toSign.forEach((c) => {
      const candidate = c.rawPath || c.url || '';
      signedCandidatesRef.current[c.id] = candidate;
      pendingFlags[c.id] = true;
    });
    setSigningIds((prev) => ({ ...prev, ...pendingFlags }));

    void Promise.allSettled(
      toSign.map(async (card) => {
        const candidate = card.rawPath || card.url || '';
        const res = await resolveKycPhotoUrl(candidate);
        if (!active) return;
        if (res.url) {
          setResolvedUrls((prev) =>
            prev[card.id] === res.url ? prev : { ...prev, [card.id]: res.url }
          );
          setBrokenImages((prev) => {
            const bk = `${user.id}-${card.id}`;
            if (!prev[bk]) return prev;
            const next = { ...prev };
            delete next[bk];
            return next;
          });
        }
      })
    ).finally(() => {
      if (!active) return;
      setSigningIds((prev) => {
        const next = { ...prev };
        toSign.forEach((c) => {
          delete next[c.id];
        });
        return next;
      });
    });

    return () => {
      active = false;
    };
  }, [rawCards, user.id]);

  const cards = useMemo(() => {
    const mapped = rawCards.map((card) => {
      let displayUrl = resolvedUrls[card.id] || card.url;
      let rawPath = card.rawPath;
      let fieldHint = card.fieldHint;
      let subtitle = card.subtitle;
      let sourceTable = card.sourceTable;

      const canonicalFromStorage = storageKycFiles[card.slotKey];
      if (
        canonicalFromStorage?.url &&
        (!displayUrl || brokenImages[`${user.id}-${card.id}`])
      ) {
        displayUrl = canonicalFromStorage.url;
        rawPath = canonicalFromStorage.storagePath;
        sourceTable = 'kyc-documentos';
        fieldHint = `kyc-documentos/${canonicalFromStorage.storagePath}`;
        subtitle = canonicalFromStorage.subtitle;
      }

      const localStatus = photoStatuses[card.id];
      return {
        ...card,
        sourceTable,
        displayUrl,
        rawPath,
        fieldHint,
        subtitle,
        estado: localStatus?.estado ?? card.estado,
        motivo_rechazo: localStatus?.motivo ?? card.motivo_rechazo,
      };
    });

    // Final deduplication pass after URL signing so two fields resolving to identical URL appear once
    const seenResolved = new Set<string>();
    return mapped.filter((card) => {
      if (!card.displayUrl) return true;
      const key =
        canonicalizePhotoIdentity(card.rawPath || card.displayUrl) ||
        canonicalizePhotoIdentity(card.displayUrl);
      if (!key) return true;
      if (seenResolved.has(key)) return false;
      seenResolved.add(key);
      return true;
    });
  }, [rawCards, resolvedUrls, photoStatuses, storageKycFiles, brokenImages, user.id]);

  const availablePhotos = useMemo(
    () =>
      cards.filter((c) => {
        const cacheKey = `${user.id}-${c.id}`;
        return Boolean(c.displayUrl) && !brokenImages[cacheKey];
      }),
    [cards, user.id, brokenImages]
  );

  const assignedStoragePaths = useMemo(() => {
    const set = new Set<string>();

    const registerCandidate = (val?: string | null) => {
      if (!val) return;
      const clean = val.trim().toLowerCase();
      set.add(clean);
      const kycPath = extractKycStoragePath(val);
      if (kycPath) {
        set.add(kycPath.toLowerCase());
        const filename = kycPath.split('/').pop()?.toLowerCase();
        if (filename) set.add(filename);
      }
      const filename = val.split('/').pop()?.toLowerCase();
      if (filename) set.add(filename);
    };

    cards.forEach((c) => {
      registerCandidate(c.rawPath);
      registerCandidate(c.displayUrl);
      registerCandidate(c.fieldHint);
    });

    (user.vehiculos_registrados || []).forEach((v) => {
      registerCandidate(v.vehiculo_url);
      registerCandidate(v.placa_url);
      registerCandidate(v.tarjeta_propiedad_url);
      registerCandidate(v.soat_url);
      registerCandidate(v.licencia_url);
      v.documentos.forEach((d) => {
        registerCandidate(d.rawPath);
        registerCandidate(d.url);
      });
    });

    Object.values(storageKycFiles).forEach((f) => {
      if (f) {
        registerCandidate(f.storagePath);
        registerCandidate(f.filename);
      }
    });

    return set;
  }, [cards, user.vehiculos_registrados, storageKycFiles]);

  const unassignedStorageFiles = useMemo(() => {
    return allStorageFiles.filter((f) => {
      const p = f.storagePath.toLowerCase();
      const n = f.name.toLowerCase();
      if (assignedStoragePaths.has(p) || assignedStoragePaths.has(n)) {
        return false;
      }
      return true;
    });
  }, [allStorageFiles, assignedStoragePaths]);

  const activeLightboxPhoto =
    lightboxIndex !== null && availablePhotos[lightboxIndex]
      ? availablePhotos[lightboxIndex]
      : null;

  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
      } else if (e.key === 'ArrowRight' && availablePhotos.length > 1) {
        setZoom(1);
        setRotation(0);
        setLightboxRejectOpen(false);
        setLightboxIndex((prev) =>
          prev === null ? 0 : (prev + 1) % availablePhotos.length
        );
      } else if (e.key === 'ArrowLeft' && availablePhotos.length > 1) {
        setZoom(1);
        setRotation(0);
        setLightboxRejectOpen(false);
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

  const handleImageError = async (card: (typeof cards)[number]) => {
    const cacheKey = `${user.id}-${card.id}`;
    const candidate = card.rawPath || card.url || '';
    if (!retriedIds[cacheKey] && candidate && !/^data:image\//i.test(candidate)) {
      setRetriedIds((prev) => ({ ...prev, [cacheKey]: true }));
      setSigningIds((prev) => ({ ...prev, [card.id]: true }));
      try {
        const res = await resolveKycPhotoUrl(candidate, { forceSign: true });
        if (res.url && res.url !== card.displayUrl) {
          setResolvedUrls((prev) => ({ ...prev, [card.id]: res.url }));
          return;
        }
      } finally {
        setSigningIds((prev) => {
          const next = { ...prev };
          delete next[card.id];
          return next;
        });
      }
    }
    setBrokenImages((prev) => ({ ...prev, [cacheKey]: true }));
  };

  const openLightbox = (cardId: string) => {
    const idx = availablePhotos.findIndex((p) => p.id === cardId);
    if (idx === -1) return;
    setZoom(1);
    setRotation(0);
    setLightboxRejectOpen(false);
    setLightboxReason('');
    setLightboxIndex(idx);
  };

  const handleSaveLicenseExpiry = async () => {
    setPhotoFeedback(null);
    setSavingLicenseExpiry(true);
    try {
      const cleanDate = licenseExpiryInput.trim() || null;
      const result = await updateDriverLicenseExpiry(user, cleanDate);
      if (onUserPatched) {
        onUserPatched(user.id, { licencia_vencimiento: cleanDate });
      }
      setPhotoFeedback({
        type: 'success',
        text: result.persisted
          ? `Fecha de vencimiento de licencia guardada en ${result.updatedTables.join(' y ')}.`
          : 'Vigencia actualizada en pantalla. Si deseas persistirla, verifica que exista la columna licencia_vencimiento en vehiculos_documentos o usuarios.',
      });
    } catch (err) {
      setPhotoFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo guardar la fecha de vencimiento: ${err.message}`
            : 'Error al guardar fecha de vencimiento.',
      });
    } finally {
      setSavingLicenseExpiry(false);
    }
  };

  const handleIndividualPhotoDecision = async (
    card: (typeof cards)[number],
    status: DocumentPhotoStatus,
    reason?: string
  ) => {
    setPhotoFeedback(null);
    setPhotoActionLoading(`${card.id}:${status}`);
    try {
      const result = await updateIndividualDocumentStatus(
        user,
        {
          fieldKey: card.fieldKey,
          slotKey: card.slotKey,
          label: card.title,
          sourceTable: card.sourceTable,
        },
        status,
        reason
      );

      setPhotoStatuses((prev) => ({
        ...prev,
        [card.id]: {
          estado: status,
          motivo:
            status === 'rechazado'
              ? (reason || '').trim() || 'Foto rechazada'
              : null,
        },
      }));

      if (onUserPatched) {
        onUserPatched(user.id, result.updatedUserPatch);
      }

      setCardRejectOpenId(null);
      setCardRejectReason('');
      setLightboxRejectOpen(false);
      setLightboxReason('');

      const tablesText =
        result.updatedTables.length > 0
          ? ` Guardado en ${result.updatedTables.join(' y ')}.`
          : '';
      setPhotoFeedback({
        type: 'success',
        text:
          status === 'aprobado'
            ? `Foto "${card.title}" aprobada.${tablesText}`
            : `Foto "${card.title}" negada / rechazada.${tablesText}`,
      });
    } catch (err) {
      setPhotoFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo actualizar "${card.title}": ${err.message}`
            : 'Error al actualizar el estado de la foto.',
      });
    } finally {
      setPhotoActionLoading(null);
    }
  };

  const handleLightboxApprove = async () => {
    if (!activeLightboxPhoto) return;
    if (activeLightboxPhoto.rawPath) {
      await handleIndividualPhotoDecision(activeLightboxPhoto, 'aprobado');
      return;
    }
    if (onApprove) {
      await onApprove();
      setLightboxIndex(null);
    }
  };

  const handleLightboxRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLightboxPhoto || !lightboxReason.trim()) return;
    if (activeLightboxPhoto.rawPath) {
      await handleIndividualPhotoDecision(
        activeLightboxPhoto,
        'rechazado',
        lightboxReason.trim()
      );
      return;
    }
    if (onRejectWithReason) {
      await onRejectWithReason(lightboxReason.trim());
      setLightboxRejectOpen(false);
      setLightboxReason('');
      setLightboxIndex(null);
    }
  };

  const getStatusStyle = (estado: DocumentPhotoStatus) => {
    if (estado === 'aprobado') {
      return {
        label: 'Aprobada',
        className: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
      };
    }
    if (estado === 'rechazado') {
      return {
        label: 'Negada',
        className: 'border-red-500/35 bg-red-500/15 text-red-300',
      };
    }
    return {
      label: 'Pendiente',
      className: 'border-[#FACC15]/30 bg-[#FACC15]/10 text-[#FACC15]',
    };
  };

  const effectiveMode: GalleryMode = mode ?? 'conductor';

  return (
    <div className="space-y-6">
      {photoFeedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
            photoFeedback.type === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/35 bg-red-500/10 text-red-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {photoFeedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-red-400" />
            )}
            <span>{photoFeedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setPhotoFeedback(null)}
            className="underline opacity-75 hover:opacity-100 cursor-pointer"
          >
            Ocultar
          </button>
        </div>
      )}

      {/* Upper Section: User's 4 Personal Identity Documents ONLY (Selfie de perfil, Cédula Frente, Cédula Reverso, Selfie sosteniendo cédula) */}
      <section className="space-y-3">
        <div>
          <h4 className="text-sm font-bold text-white">
            Documentos Personales del Usuario
          </h4>
          <p className="text-xs text-[#94A3B8]">
            Las 4 fotos de identidad del usuario: Selfie de perfil, Cédula (Frente), Cédula (Reverso) y Selfie sosteniendo cédula.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {cards.map((card) => {
          const cacheKey = `${user.id}-${card.id}`;
          const isSigning = Boolean(signingIds[card.id]);
          const isMissingOrBroken =
            !card.displayUrl || Boolean(brokenImages[cacheKey]);
          const statusStyle = getStatusStyle(card.estado);
          const isApprovingThis = photoActionLoading === `${card.id}:aprobado`;
          const isRejectingThis = photoActionLoading === `${card.id}:rechazado`;
          const isRejectFormOpen = cardRejectOpenId === card.id;
          const isDriverLicenseCard = card.slotKey === 'licencia_frente';

          return (
            <div
              key={card.id}
              className={`flex flex-col overflow-hidden rounded-xl border bg-[#0B1120] transition ${
                isDriverLicenseCard && licenseValidity.state === 'vencida'
                  ? 'border-red-500/45'
                  : card.estado === 'aprobado'
                  ? 'border-emerald-500/30'
                  : card.estado === 'rechazado'
                  ? 'border-red-500/35'
                  : 'border-white/10'
              }`}
            >
              {/* Card Header */}
              <div className="flex items-start justify-between gap-2 border-b border-white/10 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[10px] font-semibold tracking-wide text-[#FACC15] uppercase">
                      {card.categoryLabel}
                    </p>
                    <span
                      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusStyle.className}`}
                    >
                      {statusStyle.label}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-white truncate">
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

              {/* Large Preview Canvas */}
              <div className="relative h-60 w-full bg-[#090E1A]">
                {isSigning && !card.displayUrl ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-[#94A3B8]">
                    <Loader2 className="h-6 w-6 animate-spin text-[#FACC15]" />
                    <span>Cargando foto desde kyc-documentos...</span>
                  </div>
                ) : !isMissingOrBroken && card.displayUrl ? (
                  <button
                    type="button"
                    onClick={() => openLightbox(card.id)}
                    className="group relative h-full w-full cursor-zoom-in overflow-hidden"
                  >
                    <img
                      src={card.displayUrl}
                      alt={`${card.title} de ${user.nombre}`}
                      referrerPolicy="no-referrer"
                      onError={() => void handleImageError(card)}
                      className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                    {isSigning && (
                      <div className="absolute right-2.5 top-2.5 rounded-lg bg-[#0B1120]/80 p-1.5">
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FACC15]" />
                      </div>
                    )}
                  </button>
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center px-5 text-center">
                    <ImageOff className="h-7 w-7 text-[#475569]" />
                    <p className="mt-2 text-xs font-medium text-[#94A3B8]">
                      {card.rawPath
                        ? 'No se pudo cargar la imagen desde Storage'
                        : 'Archivo no adjuntado aún'}
                    </p>
                    {card.rawPath && (
                      <p className="mt-1 max-w-full truncate font-mono text-[10px] text-[#64748B]">
                        {card.rawPath}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Live License Plate Text Strip + Upload / Replace Control */}
              {card.slotKey === 'placa' && (
                <div className="border-t border-white/10 bg-[#0E1629] px-3.5 py-2.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-[#CBD5E1]">
                      Placa registrada
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(user.placas_registradas && user.placas_registradas.length > 0
                        ? user.placas_registradas
                        : [user.vehiculo_placa]
                      ).map((plate) => (
                        <span
                          key={plate}
                          className={`inline-flex items-center rounded border px-2.5 py-0.5 font-mono text-xs font-bold tracking-wider uppercase ${
                            plate !== 'Sin placa'
                              ? 'border-[#0B1120] bg-[#FACC15] text-[#0B1120] shadow-sm'
                              : 'border-white/15 bg-white/5 text-[#94A3B8]'
                          }`}
                        >
                          {plate}
                        </span>
                      ))}
                    </div>
                  </div>

                  <input
                    ref={plateFileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handlePlateFileSelected(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploadingPlatePhoto}
                    onClick={() => plateFileInputRef.current?.click()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#FACC15]/12 px-3 py-1.5 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/22 disabled:opacity-50 cursor-pointer"
                  >
                    {uploadingPlatePhoto ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Subiendo foto de placa...
                      </>
                    ) : (
                      <>
                        <Upload className="h-3.5 w-3.5" />
                        {isMissingOrBroken
                          ? 'Subir foto de placa desde el computador'
                          : 'Reemplazar foto de placa'}
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* License Expiration Date Control inside Licencia de Conducción Card */}
              {isDriverLicenseCard && (
                <div className="border-t border-white/10 bg-[#0E1629] px-3.5 py-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#CBD5E1]">
                      <CalendarClock className="h-3.5 w-3.5 text-[#FACC15]" />
                      Vigencia de la licencia
                    </span>
                    <span
                      className={`inline-flex items-center rounded border px-2 py-0.5 text-[10px] font-semibold ${licenseValidity.badgeClass}`}
                    >
                      {licenseValidity.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      aria-label="Fecha de vencimiento de la licencia de conducción"
                      value={licenseExpiryInput}
                      onChange={(e) => setLicenseExpiryInput(e.target.value)}
                      className="flex-1 min-w-0 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
                    />
                    <button
                      type="button"
                      disabled={savingLicenseExpiry}
                      onClick={() => void handleSaveLicenseExpiry()}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#FACC15] px-3 py-1.5 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-50 cursor-pointer"
                    >
                      {savingLicenseExpiry ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      Guardar
                    </button>
                  </div>

                  <p className="text-[11px] text-[#94A3B8]">
                    {licenseValidity.detail}
                  </p>
                </div>
              )}

              {/* Per-Photo Rejection Note */}
              {card.estado === 'rechazado' && card.motivo_rechazo && (
                <div className="border-t border-red-500/25 bg-red-500/10 px-3.5 py-2 text-[11px] text-red-200">
                  Motivo:{' '}
                  <span className="font-medium">{card.motivo_rechazo}</span>
                </div>
              )}

              {/* Per-Photo Approve / Deny Controls */}
              {card.rawPath && (
                <div className="border-t border-white/[0.08] bg-[#101829] px-3 py-2.5 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={photoActionLoading !== null}
                      onClick={() =>
                        void handleIndividualPhotoDecision(card, 'aprobado')
                      }
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        card.estado === 'aprobado'
                          ? 'bg-emerald-500 text-[#0B1120]'
                          : 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                      }`}
                    >
                      {isApprovingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      Aprobar foto
                    </button>

                    <button
                      type="button"
                      disabled={photoActionLoading !== null}
                      onClick={() => {
                        setCardRejectOpenId((prev) =>
                          prev === card.id ? null : card.id
                        );
                        setCardRejectReason(card.motivo_rechazo || '');
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                        card.estado === 'rechazado'
                          ? 'bg-red-500 text-white'
                          : 'border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                      }`}
                    >
                      {isRejectingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5" />
                      )}
                      Negar foto
                    </button>
                  </div>

                  {isRejectFormOpen && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleIndividualPhotoDecision(
                          card,
                          'rechazado',
                          cardRejectReason.trim() || 'Foto ilegible o incorrecta'
                        );
                      }}
                      className="space-y-2 rounded-lg border border-red-500/30 bg-[#0B1120] p-2.5"
                    >
                      <input
                        type="text"
                        value={cardRejectReason}
                        onChange={(e) => setCardRejectReason(e.target.value)}
                        placeholder="Motivo para negar / rechazar esta foto..."
                        className="w-full rounded-md border border-white/10 bg-[#151E32] px-2.5 py-1.5 text-xs text-white placeholder-[#64748B] outline-none focus:border-red-400"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setCardRejectOpenId(null)}
                          className="text-[11px] text-[#94A3B8] hover:text-white cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          disabled={photoActionLoading !== null}
                          className="rounded-md bg-red-500 px-3 py-1 text-[11px] font-semibold text-white hover:bg-red-600 cursor-pointer disabled:opacity-50"
                        >
                          Confirmar rechazo
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {card.slotKey !== 'placa' && isMissingOrBroken && (
                card.fieldHint ? (
                  <div className="border-t border-white/[0.06] bg-[#0D1424] px-3.5 py-2 text-[10px] font-mono text-[#94A3B8] break-all space-y-0.5">
                    <p className="text-[#CBD5E1]">Columna: {card.fieldHint}</p>
                    <p className="text-[#64748B]">
                      Valor: {card.rawPath ? `"${card.rawPath}"` : 'null'}
                    </p>
                  </div>
                ) : (
                  <div className="border-t border-white/[0.06] bg-[#0D1424] px-3.5 py-2 text-[10px] font-mono text-[#94A3B8] space-y-1">
                    {(() => {
                      const diagnostics = getSlotColumnDiagnostics(user, card.slotKey);
                      if (diagnostics.length === 0) {
                        return (
                          <p className="text-[#64748B]">
                            Columna: sin columna coincidente en usuarios / vehiculos_documentos (null)
                          </p>
                        );
                      }
                      return diagnostics.map((line) => (
                        <p key={line} className="break-all leading-relaxed text-[#64748B]">
                          {line}
                        </p>
                      ));
                    })()}
                  </div>
                )
              )}
            </div>
          );
        })}
        </div>
      </section>

      {/* 4-Modality Navigation Bar (Pasajero, Moto, Carro, Taxi) + Per-Vehicle 5-Document Tabs */}
      <div className="border-t border-white/10 pt-5">
        <DriverVehicleCategories
          user={user}
          mode={effectiveMode}
          onUserPatched={onUserPatched}
        />
      </div>

      {/* 4. Archivos adicionales en carpeta: Si el usuario tiene alguna otra foto subida en kyc-documentos que no haya entrado en las tarjetas anteriores */}
      <section className="rounded-xl border border-white/10 bg-[#0B1120] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[#FACC15]" />
            <h4 className="text-sm font-bold text-white">
              Archivos adicionales en carpeta (kyc-documentos/{user.id}/)
            </h4>
          </div>
          <span
            className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${
              unassignedStorageFiles.length > 0
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                : 'border-white/15 bg-white/5 text-[#94A3B8]'
            }`}
          >
            {loadingExtraFiles
              ? 'Escaneando archivos...'
              : `${unassignedStorageFiles.length} archivo(s) no asignado(s)`}
          </span>
        </div>

        <p className="text-xs text-[#94A3B8]">
          Cualquier otra fotografía o documento subido a la carpeta de Storage del usuario que no haya entrado en las tarjetas anteriores se muestra aquí para que ningún archivo quede oculto.
        </p>

        {loadingExtraFiles ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-[#94A3B8]">
            <Loader2 className="h-4 w-4 animate-spin text-[#FACC15]" />
            <span>Escaneando kyc-documentos/{user.id}/...</span>
          </div>
        ) : unassignedStorageFiles.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/10 bg-[#101829] p-4 text-center text-xs text-[#64748B]">
            No hay archivos sueltos adicionales en la carpeta de Storage de este usuario. Todos los documentos están mapeados a sus tarjetas correspondientes.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {unassignedStorageFiles.map((file) => {
              const isPdf = /\.pdf$/i.test(file.name);
              return (
                <div
                  key={file.storagePath}
                  className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#11192B] transition hover:border-[#FACC15]/40"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3 py-2 bg-[#0E1629]">
                    <span
                      className="font-mono text-xs font-semibold text-white truncate"
                      title={file.name}
                    >
                      {file.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setExtraZoom(1);
                        setExtraRotation(0);
                        setExtraLightboxFile(file);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-white/10 bg-[#151E32] px-2 py-0.5 text-[10px] text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                    >
                      <Maximize2 className="h-3 w-3" />
                      Ver
                    </button>
                  </div>

                  <div className="relative h-40 w-full bg-[#090E1A] flex items-center justify-center">
                    {isPdf ? (
                      <div className="flex flex-col items-center justify-center gap-1 text-[#94A3B8]">
                        <FileText className="h-8 w-8 text-red-400" />
                        <span className="text-[11px] font-mono">Documento PDF</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setExtraZoom(1);
                          setExtraRotation(0);
                          setExtraLightboxFile(file);
                        }}
                        className="h-full w-full cursor-zoom-in overflow-hidden"
                      >
                        <img
                          src={file.url}
                          alt={file.name}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-contain"
                        />
                      </button>
                    )}
                  </div>

                  <div className="border-t border-white/[0.06] bg-[#0E1629] p-2 space-y-1">
                    <p className="font-mono text-[10px] text-[#94A3B8] break-all">
                      kyc-documentos/{file.storagePath}
                    </p>
                    {file.updated_at && (
                      <p className="text-[10px] text-[#64748B]">
                        Subido: {new Date(file.updated_at).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Lightbox for Extra Storage Files */}
      {extraLightboxFile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Visualización de ${extraLightboxFile.name}`}
          className="fixed inset-0 z-50 flex flex-col bg-[#0B1120]/96 backdrop-blur-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-[#151E32] px-6 py-4">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FACC15]">
                Archivo adicional de Storage · kyc-documentos/{extraLightboxFile.storagePath}
              </p>
              <h4 className="text-base font-bold text-white truncate">
                {extraLightboxFile.name}
              </h4>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setExtraZoom((z) => Math.max(0.5, z - 0.25))}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <ZoomOut className="h-3.5 w-3.5" />
                Alejar
              </button>
              <span className="font-mono text-xs text-[#CBD5E1] px-1.5 tabular-nums">
                {Math.round(extraZoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setExtraZoom((z) => Math.min(3.5, z + 0.25))}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <ZoomIn className="h-3.5 w-3.5" />
                Acercar
              </button>
              <button
                type="button"
                onClick={() => setExtraRotation((r) => (r + 90) % 360)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#0B1120] px-2.5 py-1.5 text-xs text-white hover:border-[#FACC15]/50 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Rotar 90°
              </button>
              <a
                href={extraLightboxFile.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#0B1120] px-3 py-1.5 text-xs font-semibold text-white hover:border-white/30 cursor-pointer"
              >
                Abrir en nueva pestaña
              </a>
              <button
                type="button"
                onClick={() => setExtraLightboxFile(null)}
                className="ml-1 inline-flex items-center gap-1 rounded-lg bg-[#FACC15] px-3.5 py-1.5 text-xs font-semibold text-[#0B1120] hover:bg-[#FDE047] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Cerrar
              </button>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center overflow-auto p-8">
            {/\.pdf$/i.test(extraLightboxFile.name) ? (
              <div className="flex flex-col items-center gap-3 text-white">
                <FileText className="h-16 w-16 text-red-400" />
                <p className="text-sm font-semibold">{extraLightboxFile.name}</p>
                <a
                  href={extraLightboxFile.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg bg-[#FACC15] px-4 py-2 text-xs font-bold text-[#0B1120] hover:bg-[#FDE047]"
                >
                  Ver PDF completo en nueva pestaña
                </a>
              </div>
            ) : (
              <img
                src={extraLightboxFile.url}
                alt={extraLightboxFile.name}
                referrerPolicy="no-referrer"
                style={{
                  transform: `scale(${extraZoom}) rotate(${extraRotation}deg)`,
                  transition: 'transform 150ms cubic-bezier(0.16, 1, 0.3, 1)',
                }}
                className="max-h-[75vh] max-w-full rounded-lg object-contain"
              />
            )}
          </div>
        </div>
      )}

      {/* Full-Screen Zoomable Lightbox with Per-Photo Approve / Deny Actions */}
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
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FACC15]">
                  {activeLightboxPhoto.categoryLabel} · Foto {lightboxIndex + 1}{' '}
                  de {availablePhotos.length}
                </p>
                <span
                  className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    getStatusStyle(activeLightboxPhoto.estado).className
                  }`}
                >
                  {getStatusStyle(activeLightboxPhoto.estado).label}
                </span>
                {activeLightboxPhoto.slotKey === 'licencia_frente' && (
                  <span
                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${licenseValidity.badgeClass}`}
                  >
                    {licenseValidity.label}
                  </span>
                )}
              </div>
              <h4 className="text-base font-bold text-white truncate">
                {activeLightboxPhoto.title} — {user.nombre}
              </h4>
              <p className="text-xs text-[#94A3B8]">
                {user.numero_cedula ? `CC ${user.numero_cedula} · ` : ''}
                {user.vehiculo_placa !== 'Sin placa' && mode !== 'pasajero'
                  ? `Placa ${user.vehiculo_placa} · `
                  : ''}
                {activeLightboxPhoto.subtitle}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setLightboxRejectOpen((prev) => !prev)}
                disabled={photoActionLoading !== null || actionLoading !== null}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 transition hover:bg-red-500/20 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <XCircle className="h-3.5 w-3.5" />
                Negar / Rechazar foto
              </button>

              <button
                type="button"
                onClick={() => void handleLightboxApprove()}
                disabled={photoActionLoading !== null || actionLoading !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-[#0B1120] transition hover:bg-emerald-400 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {photoActionLoading === `${activeLightboxPhoto.id}:aprobado` ||
                actionLoading === 'approve' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Aprobar foto
              </button>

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
          {lightboxRejectOpen && (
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
                  placeholder="Escribe el motivo del rechazo para esta foto..."
                  className="flex-1 min-w-[260px] rounded-lg border border-white/10 bg-[#0B1120] px-3.5 py-2 text-sm text-white placeholder-[#64748B] outline-none focus:border-red-400"
                />
                <button
                  type="submit"
                  disabled={
                    photoActionLoading !== null ||
                    actionLoading === 'reject' ||
                    !lightboxReason.trim()
                  }
                  className="inline-flex items-center gap-2 rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-50 cursor-pointer"
                >
                  {photoActionLoading === `${activeLightboxPhoto.id}:rechazado` ||
                  actionLoading === 'reject' ? (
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
                  setLightboxRejectOpen(false);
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

            {activeLightboxPhoto.displayUrl && (
              <img
                src={activeLightboxPhoto.displayUrl}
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
                  setLightboxRejectOpen(false);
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
                    setLightboxRejectOpen(false);
                    setLightboxIndex(idx);
                  }}
                  className={`flex shrink-0 items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition cursor-pointer ${
                    idx === lightboxIndex
                      ? 'border-[#FACC15] bg-[#FACC15]/10'
                      : 'border-white/10 bg-[#0B1120] hover:border-white/25'
                  }`}
                >
                  {photo.displayUrl && (
                    <img
                      src={photo.displayUrl}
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
                      {getStatusStyle(photo.estado).label} · {photo.categoryLabel}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
