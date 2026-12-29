import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Bike,
  CalendarClock,
  Car,
  CarTaxiFront,
  CheckCircle2,
  ImageOff,
  Loader2,
  Maximize2,
  RotateCw,
  Save,
  ShieldCheck,
  Upload,
  User,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  detectVehicleCategoryFromRow,
  extractKycStoragePath,
  fetchFreshUserVehicleData,
  formatVehicleCategoryLabel,
  listUnassignedRootVehicleStorageFiles,
  moveVehicleOrStorageToCategory,
  resolveKycPhotoUrl,
  resolveUserStorageKycFiles,
  resolveVehicleCategoryStorageFiles,
  toggleUserModalityStatus,
  updateDriverLicenseExpiry,
  updateIndividualDocumentStatus,
  updateVehicleHeaderDetails,
  updateVehicleSoatExpiry,
  uploadDriverPlatePhoto,
  uploadDriverVehiclePhoto,
  type ResolvedCanonicalKycFile,
} from '../lib/moxiService';
import type {
  DocumentPhotoStatus,
  DriverVehicleRecord,
  KycDocumentSlotKey,
  ModalityKey,
  ModalityStatus,
  MoxiUser,
  UserDocumentPhoto,
  VehicleCategory,
  VerificationStatus,
} from '../types/moxi';
import { PRESET_REJECTION_REASONS, evaluateDateValidity } from './UserDocumentsGallery';

interface DriverVehicleCategoriesProps {
  user: MoxiUser;
  mode?: 'conductor' | 'pasajero';
  onUserPatched?: (userId: string, patch: Partial<MoxiUser>) => void;
}

interface VehicleCardItem {
  id: string;
  slotKey: KycDocumentSlotKey;
  fieldKey: string;
  sourceTable: string;
  title: string;
  subtitle: string;
  url: string | null;
  rawPath: string | null;
  estado: DocumentPhotoStatus;
  motivo_rechazo?: string | null;
  vehicleRowId?: string;
  vehicleCategory: VehicleCategory;
}

const MODALITY_TABS: Array<{
  id: ModalityKey;
  emoji: string;
  label: string;
}> = [
  { id: 'pasajero', emoji: '🧍', label: 'Pasajero' },
  { id: 'moto', emoji: '🏍️', label: 'Moto' },
  { id: 'carro', emoji: '🚗', label: 'Carro' },
  { id: 'taxi', emoji: '🚕', label: 'Taxi' },
];

const VEHICLE_TABS: Array<{
  id: VehicleCategory;
  emoji: string;
  label: string;
  emptyTitle: string;
  emptySubtitle: string;
}> = [
  {
    id: 'moto',
    emoji: '🏍️',
    label: 'Moto',
    emptyTitle: 'Sin moto registrada para este conductor',
    emptySubtitle:
      'No hay filas de motocicleta en vehiculos_documentos ni archivos en /{userId}/moto/.',
  },
  {
    id: 'carro',
    emoji: '🚗',
    label: 'Carro',
    emptyTitle: 'Sin carro registrado para este conductor',
    emptySubtitle:
      'No hay filas de automóvil en vehiculos_documentos ni archivos en /{userId}/carro/.',
  },
  {
    id: 'taxi',
    emoji: '🚕',
    label: 'Taxi',
    emptyTitle: 'Sin taxi registrado para este conductor',
    emptySubtitle:
      'No hay filas de taxi en vehiculos_documentos ni archivos en /{userId}/taxi/.',
  },
];

function getVehicleStatusMeta(status: VerificationStatus): {
  label: string;
  className: string;
} {
  if (status === 'aprobado') {
    return {
      label: 'Aprobado',
      className: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (status === 'rechazado') {
    return {
      label: 'Deshabilitado',
      className: 'border-red-500/35 bg-red-500/15 text-red-300',
    };
  }
  if (status === 'pendiente_con_permiso') {
    return {
      label: 'Pend. CON permiso',
      className: 'border-[#FACC15]/35 bg-[#FACC15]/12 text-[#FACC15]',
    };
  }
  if (status === 'pendiente_sin_permiso') {
    return {
      label: 'Pend. SIN permiso',
      className: 'border-orange-500/35 bg-orange-500/15 text-orange-300',
    };
  }
  return {
    label: 'Pendiente',
    className: 'border-[#FACC15]/30 bg-[#FACC15]/10 text-[#FACC15]',
  };
}

function getModalityBadge(status: ModalityStatus): {
  text: string;
  className: string;
} {
  switch (status) {
    case 'habilitado':
      return {
        text: '✅ Habilitado / Aprobado',
        className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
      };
    case 'deshabilitado':
      return {
        text: '⛔ Deshabilitado',
        className: 'border-red-500/40 bg-red-500/15 text-red-300',
      };
    case 'pendiente':
      return {
        text: '⏳ Pendiente',
        className: 'border-[#FACC15]/35 bg-[#FACC15]/12 text-[#FACC15]',
      };
    default:
      return {
        text: '⚪ No registrado',
        className: 'border-white/15 bg-white/[0.04] text-[#94A3B8]',
      };
  }
}

function getPhotoStatusMeta(estado: DocumentPhotoStatus): {
  label: string;
  className: string;
} {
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
}

interface VehicleHeaderFormState {
  placa: string;
  marca: string;
  modelo: string;
  color: string;
  soat_vencimiento: string;
  tecnomecanica_vencimiento: string;
  licencia_vencimiento: string;
}

function normalizeDateForInput(raw: unknown): string {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const dmyMatch = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return '';
}

function pickFirstStringFromRows(rows: Array<Record<string, unknown> | null | undefined>, keys: string[]): string {
  for (const row of rows) {
    if (!row) continue;
    for (const key of keys) {
      const val = row[key];
      if (val === undefined || val === null) continue;
      const str = String(val).trim();
      if (str && str.toLowerCase() !== 'null' && str.toLowerCase() !== 'sin placa') {
        return str;
      }
    }
  }
  return '';
}

function pickFirstDateByRegex(
  rows: Array<Record<string, unknown> | null | undefined>,
  topicRegex: RegExp
): string {
  for (const row of rows) {
    if (!row) continue;
    for (const [key, val] of Object.entries(row)) {
      if (val === undefined || val === null) continue;
      const lower = key.toLowerCase();
      if (!topicRegex.test(lower)) continue;
      if (
        /(url|path|foto|photo|img|image|file|bucket|mime|nombre|name|estado|status|motivo|razon|reason|nota|observ|numero|num|poliza|aseguradora|compania)/i.test(
          lower
        )
      ) {
        continue;
      }
      if (!/(venc|expir|vigen|expiry|fecha|date|due|valid|vence)/i.test(lower)) {
        continue;
      }
      const norm = normalizeDateForInput(val);
      if (norm) return norm;
    }
  }
  return '';
}

/**
 * Reads Placa, Marca, Modelo, Color, Vencimiento SOAT and Vencimiento Tecnomecánica
 * using the first non-null value found across vehiculos_documentos and usuarios.
 */
function extractPreloadedVehicleFields(
  vehicle: DriverVehicleRecord,
  user: MoxiUser
): VehicleHeaderFormState {
  const docRow =
    vehicle.rawRow &&
    !vehicle.id.startsWith('usuarios_') &&
    !vehicle.id.startsWith('storage_')
      ? vehicle.rawRow
      : null;
  const extraDocRows = (user.raw_vehiculo_docs || []).filter(
    (r) => r && r !== docRow
  );
  const userRow = user.raw_usuario || null;
  const rows = [
    docRow,
    ...extraDocRows,
    user.raw_vehiculo_doc || null,
    userRow,
  ];

  const vehiclePlacaClean =
    vehicle.placa && vehicle.placa.trim().toLowerCase() !== 'sin placa'
      ? vehicle.placa.trim()
      : '';
  const userPlacaClean =
    user.vehiculo_placa && user.vehiculo_placa.trim().toLowerCase() !== 'sin placa'
      ? user.vehiculo_placa.trim()
      : '';

  const placa = (
    vehiclePlacaClean ||
    pickFirstStringFromRows(rows, ['active_plate', 'placa', 'plate', 'vehiculo_placa', 'placa_vehiculo', 'numero_placa', 'license_plate', 'matricula']) ||
    userPlacaClean
  ).toUpperCase();

  const marca =
    (vehicle.marca || '').trim() ||
    pickFirstStringFromRows(rows, ['marca', 'moto_brand', 'vehiculo_marca', 'marca_vehiculo', 'vehicle_make', 'brand', 'make']) ||
    (user.vehiculo_marca || '').trim();

  const modelo =
    (vehicle.modelo || '').trim() ||
    pickFirstStringFromRows(rows, ['modelo', 'moto_model', 'vehiculo_modelo', 'modelo_vehiculo', 'vehicle_model', 'model', 'linea']) ||
    (user.vehiculo_modelo || '').trim();

  const color =
    (vehicle.color || '').trim() ||
    pickFirstStringFromRows(rows, ['color', 'moto_color', 'vehiculo_color', 'color_vehiculo', 'vehicle_color']) ||
    (user.vehiculo_color || '').trim();

  const soatKeys = [
    'soat_vencimiento',
    'fecha_vencimiento_soat',
    'vencimiento_soat',
    'soat_fecha_vencimiento',
    'soat_vigencia',
    'vigencia_soat',
    'fecha_soat',
    'soat_expiracion',
    'soat_expiry',
    'soat_expiry_date',
    'soat_expiration',
    'soat_expiration_date',
    'soat_exp',
    'fecha_expiracion_soat',
    'expiracion_soat',
    'soat_valid_until',
    'soat_due_date',
    'soat_vence',
  ];

  const tecnoKeys = [
    'tecnomecanica_vencimiento',
    'tecno_vencimiento',
    'vencimiento_tecnomecanica',
    'fecha_vencimiento_tecnomecanica',
    'tecnomecanica_fecha_vencimiento',
    'tecnomecanica_vigencia',
    'vigencia_tecnomecanica',
    'fecha_tecnomecanica',
    'tecnomecanica_expiracion',
    'tecnomecanica_expiry',
    'tecnomecanica_expiry_date',
    'tecnomecanica_expiration',
    'tecnomecanica_expiration_date',
    'tecnomecanica_vence',
    'rtm_vencimiento',
    'fecha_vencimiento_rtm',
    'vencimiento_rtm',
    'rtm_fecha_vencimiento',
    'rtm_expiry',
    'rtm_expiry_date',
    'vencimiento_tecno',
    'tecno_expiry',
    'tecno_expiry_date',
    'tecno_expiration',
    'tecno_exp',
    'tecno_expiracion',
    'fecha_expiracion_tecno',
    'tecno_vigencia',
    'vigencia_tecno',
    'fecha_tecno',
    'tecno_fecha_vencimiento',
    'tecno_vence',
  ];

  const licenseKeys = [
    'licencia_vencimiento',
    'fecha_vencimiento_licencia',
    'vencimiento_licencia',
    'licencia_fecha_vencimiento',
    'licencia_expiracion',
    'pase_vencimiento',
    'fecha_vencimiento_pase',
    'license_expiry',
    'license_expiration',
    'license_exp_date',
    'licencia_vigencia',
    'vigencia_licencia',
    'licencia_vence',
  ];

  const soatRaw =
    vehicle.soat_vencimiento ||
    pickFirstStringFromRows(rows, soatKeys) ||
    pickFirstDateByRegex(rows, /soat/i) ||
    user.soat_vencimiento ||
    '';

  const tecnoRaw =
    vehicle.tecnomecanica_vencimiento ||
    pickFirstStringFromRows(rows, tecnoKeys) ||
    pickFirstDateByRegex(rows, /(tecno|rtm|revision_tecnico)/i) ||
    user.tecnomecanica_vencimiento ||
    '';

  const licenciaRaw =
    pickFirstStringFromRows(rows, licenseKeys) ||
    pickFirstDateByRegex(rows, /(licencia|license|pase)/i) ||
    user.licencia_vencimiento ||
    '';

  return {
    placa,
    marca,
    modelo,
    color,
    soat_vencimiento: normalizeDateForInput(soatRaw),
    tecnomecanica_vencimiento: normalizeDateForInput(tecnoRaw),
    licencia_vencimiento: normalizeDateForInput(licenciaRaw),
  };
}

function buildFiveCardsForVehicle(
  vehicle: DriverVehicleRecord,
  user: MoxiUser,
  categoryStorageFiles: Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>,
  canonicalLicenseFile?: ResolvedCanonicalKycFile
): VehicleCardItem[] {
  const findDoc = (slot: KycDocumentSlotKey): UserDocumentPhoto | undefined =>
    vehicle.documentos.find((d) => d.slotKey === slot);

  const defaultStatus: DocumentPhotoStatus =
    vehicle.estado_verificacion === 'aprobado'
      ? 'aprobado'
      : vehicle.estado_verificacion === 'rechazado'
      ? 'rechazado'
      : 'pendiente';

  const makeSlotCard = (
    slotKey: KycDocumentSlotKey,
    title: string,
    subtitle: string,
    fallbackUrl: string | null,
    defaultFieldKey: string,
    storageOverride?: ResolvedCanonicalKycFile,
    scopeToVehicleRow = true
  ): VehicleCardItem => {
    const doc = findDoc(slotKey);
    const storageFile = storageOverride || categoryStorageFiles[slotKey];
    const url = doc?.url || fallbackUrl || storageFile?.url || null;
    const rawPath = doc?.rawPath || fallbackUrl || storageFile?.storagePath || null;
    return {
      id: `${vehicle.id}:${slotKey}`,
      slotKey,
      fieldKey: doc?.fieldKey || defaultFieldKey,
      sourceTable: doc?.sourceTable || (storageFile ? 'kyc-documentos' : 'vehiculos_documentos'),
      title,
      subtitle:
        storageFile && !doc?.url && !fallbackUrl
          ? `Storage: ${storageFile.storagePath}`
          : subtitle,
      url,
      rawPath,
      estado: doc?.estado ?? defaultStatus,
      motivo_rechazo: doc?.motivo_rechazo ?? null,
      vehicleRowId: scopeToVehicleRow ? vehicle.id : undefined,
      vehicleCategory: vehicle.categoria,
    };
  };

  // Exactly the 5 complete cards per vehicle tab:
  // 1. Foto del vehículo / moto (fotografía completa del vehículo)
  // 2. Foto de placa en vivo
  // 3. Tarjeta de propiedad / Licencia de tránsito
  // 4. SOAT / Seguro vigente (con su fecha de vencimiento)
  // 5. Licencia de conducción / Pase (con su fecha de vencimiento)
  return [
    makeSlotCard(
      'vehiculo',
      vehicle.categoria === 'moto'
        ? '1. Foto de la motocicleta'
        : '1. Foto del vehículo / carro',
      `Fotografía completa de ${vehicle.tipoLabel.toLowerCase()} (vehiculo.jpg / vehicle_photo.jpg)`,
      vehicle.vehiculo_url,
      'vehiculo_foto_url'
    ),
    makeSlotCard(
      'placa',
      '2. Foto de placa en vivo',
      `Verificación visual de la matrícula · ${vehicle.tipoLabel} ${vehicle.placa !== 'Sin placa' ? vehicle.placa : ''}`.trim(),
      vehicle.placa_url,
      'plate_photo_path'
    ),
    makeSlotCard(
      'tarjeta_propiedad',
      '3. Tarjeta de propiedad / Licencia de tránsito',
      `Propiedad de ${vehicle.tipoLabel.toLowerCase()} (property_card.jpg)`,
      vehicle.tarjeta_propiedad_url,
      'tarjeta_propiedad_url'
    ),
    makeSlotCard(
      'soat',
      '4. SOAT / Seguro vigente',
      `Póliza de seguro obligatorio para ${vehicle.tipoLabel.toLowerCase()}`,
      vehicle.soat_url,
      'soat_url'
    ),
    makeSlotCard(
      'licencia_frente',
      '5. Licencia de conducción (Pase)',
      'Vigencia, categoría y número del pase del conductor',
      vehicle.licencia_url || user.licencia_url,
      'licencia_url',
      categoryStorageFiles.licencia_frente || canonicalLicenseFile,
      false
    ),
  ];
}

const EMPTY_CATEGORY_STORAGE: Partial<
  Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>
> = {};

export const DriverVehicleCategories: React.FC<DriverVehicleCategoriesProps> = ({
  user,
  mode = 'conductor',
  onUserPatched,
}) => {
  const vehicles = useMemo(
    () => user.vehiculos_registrados || [],
    [user.vehiculos_registrados]
  );

  const groupedByCategory = useMemo(() => {
    const map: Record<VehicleCategory, DriverVehicleRecord[]> = {
      moto: [],
      carro: [],
      taxi: [],
    };
    vehicles.forEach((v) => {
      if (v.categoria === 'moto' || v.categoria === 'carro' || v.categoria === 'taxi') {
        map[v.categoria].push(v);
      } else {
        map.carro.push(v);
      }
    });
    return map;
  }, [vehicles]);

  const [categoryStorageFiles, setCategoryStorageFiles] = useState<
    Partial<Record<VehicleCategory, Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>>>
  >({});
  const [canonicalLicenseFile, setCanonicalLicenseFile] = useState<
    ResolvedCanonicalKycFile | undefined
  >(undefined);
  const [rootUnassignedFiles, setRootUnassignedFiles] = useState<
    ResolvedCanonicalKycFile[]
  >([]);

  const getDefaultModality = (): ModalityKey => {
    if (mode === 'pasajero' && vehicles.length === 0) return 'pasajero';
    if (groupedByCategory.moto.length > 0) return 'moto';
    if (groupedByCategory.carro.length > 0) return 'carro';
    if (groupedByCategory.taxi.length > 0) return 'taxi';
    return mode === 'pasajero' ? 'pasajero' : 'carro';
  };

  const [activeModality, setActiveModality] = useState<ModalityKey>(getDefaultModality);

  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [signingIds, setSigningIds] = useState<Record<string, boolean>>({});
  const [retriedIds, setRetriedIds] = useState<Record<string, boolean>>({});

  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [togglingModality, setTogglingModality] = useState<ModalityKey | null>(null);
  const [movingTargetKey, setMovingTargetKey] = useState<string | null>(null);
  const [uploadingVehicleId, setUploadingVehicleId] = useState<string | null>(null);
  const [cardRejectOpenId, setCardRejectOpenId] = useState<string | null>(null);
  const [cardRejectReason, setCardRejectReason] = useState('');
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Per-card editable expiry inputs (SOAT and Driver License)
  const [soatExpiryByVehicle, setSoatExpiryByVehicle] = useState<Record<string, string>>({});
  const [savingSoatId, setSavingSoatId] = useState<string | null>(null);
  const [licenseExpiryInput, setLicenseExpiryInput] = useState(
    user.licencia_vencimiento || ''
  );
  const [savingLicenseExpiry, setSavingLicenseExpiry] = useState(false);

  // Editable vehicle header details (Placa, Marca, Modelo, Color, SOAT Expiry, Tecnomecánica Expiry)
  const [vehicleHeaderData, setVehicleHeaderData] = useState<
    Record<string, VehicleHeaderFormState>
  >({});
  const [savingHeaderVehicleId, setSavingHeaderVehicleId] = useState<string | null>(null);
  const [headerFeedbackByVehicle, setHeaderFeedbackByVehicle] = useState<
    Record<string, { type: 'success' | 'error'; text: string }>
  >({});

  const [lightboxCard, setLightboxCard] = useState<VehicleCardItem | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const signedCandidatesRef = useRef<Record<string, string>>({});

  // Reset transient UI state strictly when switching user
  useEffect(() => {
    signedCandidatesRef.current = {};
    setActiveModality(getDefaultModality());
    setResolvedUrls({});
    setBrokenImages({});
    setCategoryStorageFiles({});
    setCanonicalLicenseFile(undefined);
    setRootUnassignedFiles([]);
    setCardRejectOpenId(null);
    setCardRejectReason('');
    setFeedback(null);
    setHeaderFeedbackByVehicle({});
    setLightboxCard(null);
  }, [user.id]);

  // Sync editable header & expiry inputs from vehiculos_documentos and usuarios
  useEffect(() => {
    setLicenseExpiryInput(user.licencia_vencimiento || '');
    const initialSoat: Record<string, string> = {};
    const initialHeaders: Record<string, VehicleHeaderFormState> = {};
    (user.vehiculos_registrados || []).forEach((v) => {
      const preloaded = extractPreloadedVehicleFields(v, user);
      initialSoat[v.id] = preloaded.soat_vencimiento;
      initialHeaders[v.id] = preloaded;
    });
    setSoatExpiryByVehicle(initialSoat);
    setVehicleHeaderData(initialHeaders);
  }, [
    user.id,
    user.vehiculos_registrados,
    user.raw_usuario,
    user.raw_vehiculo_docs,
    user.licencia_vencimiento,
    user.soat_vencimiento,
    user.tecnomecanica_vencimiento,
  ]);

  // Always refresh live vehicle fields & expiry dates from BOTH usuarios and vehiculos_documentos on open
  useEffect(() => {
    let active = true;
    void fetchFreshUserVehicleData(user)
      .then((fresh) => {
        if (!active) return;
        if (onUserPatched) {
          onUserPatched(user.id, fresh.updatedUserPatch);
        }
      })
      .catch(() => {
        // Keep cached data silently on transient errors
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  // Probe Storage subfolders (`{userId}/moto/`, `{userId}/carro/`, `{userId}/taxi/`) strictly without cross-leaking into Moto!
  // Only allow root fallback on a category if there is a REAL vehiculos_documentos row for that exact category.
  useEffect(() => {
    let active = true;
    const categories: VehicleCategory[] = ['moto', 'carro', 'taxi'];

    void Promise.allSettled(
      categories.map(async (cat) => {
        const hasRealRowInThisCategory = groupedByCategory[cat].length > 0;
        const found = await resolveVehicleCategoryStorageFiles(
          user.id,
          cat,
          hasRealRowInThisCategory
        );
        return { cat, found };
      })
    ).then((results) => {
      if (!active) return;
      const nextMap: Partial<
        Record<VehicleCategory, Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>>
      > = {};
      results.forEach((r) => {
        if (r.status === 'fulfilled') {
          nextMap[r.value.cat] = r.value.found;
        }
      });
      setCategoryStorageFiles(nextMap);
    });

    return () => {
      active = false;
    };
  }, [
    user.id,
    groupedByCategory.moto.length,
    groupedByCategory.carro.length,
    groupedByCategory.taxi.length,
  ]);

  // Also resolve driver's canonical license (`driver_license.jpg`) & loose unassigned root files strictly per selected user
  useEffect(() => {
    let active = true;

    void resolveUserStorageKycFiles(user).then((found) => {
      if (!active) return;
      if (found.licencia_frente) {
        setCanonicalLicenseFile(found.licencia_frente);
      }
    });

    void listUnassignedRootVehicleStorageFiles(user.id).then((loose) => {
      if (!active) return;
      setRootUnassignedFiles(loose);
    });

    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  // Show unassigned root files alert ONLY when there are loose files in `{userId}/` AND no real vehicle row in `vehiculos_documentos` claims them
  const showUnassignedRootBanner =
    rootUnassignedFiles.length > 0 && vehicles.length === 0;

  const getModalityStatus = (modality: ModalityKey): ModalityStatus => {
    if (modality === 'pasajero') {
      if (user.pasajero_habilitado === true) return 'habilitado';
      if (user.pasajero_habilitado === false) return 'deshabilitado';
      if (user.estado_verificacion === 'aprobado') return 'habilitado';
      if (
        user.estado_verificacion === 'rechazado' ||
        user.estado_verificacion === 'pendiente_sin_permiso'
      ) {
        return 'deshabilitado';
      }
      return 'pendiente';
    }

    const catVehicles = groupedByCategory[modality];
    const catStorage = categoryStorageFiles[modality] || {};
    const hasFilesInSubfolder = Object.keys(catStorage).length > 0;

    if (catVehicles.length === 0 && !hasFilesInSubfolder) {
      return 'no_registrado';
    }
    if (catVehicles.some((v) => v.estado_verificacion === 'aprobado')) {
      return 'habilitado';
    }
    if (
      catVehicles.length > 0 &&
      catVehicles.every((v) => v.estado_verificacion === 'rechazado')
    ) {
      return 'deshabilitado';
    }
    return 'pendiente';
  };

  const activeVehicleCategory: VehicleCategory | null =
    activeModality === 'pasajero' ? null : activeModality;

  const activeCategoryStorage = useMemo(
    () =>
      activeVehicleCategory
        ? categoryStorageFiles[activeVehicleCategory] ?? EMPTY_CATEGORY_STORAGE
        : EMPTY_CATEGORY_STORAGE,
    [activeVehicleCategory, categoryStorageFiles]
  );
  const hasCategoryStorageFiles = Object.keys(activeCategoryStorage).length > 0;

  const activeVehicles = useMemo(() => {
    if (!activeVehicleCategory) return [];
    const realList = groupedByCategory[activeVehicleCategory];
    if (realList.length > 0) return realList;
    if (hasCategoryStorageFiles) {
      return [
        {
          id: `storage_${user.id}_${activeVehicleCategory}`,
          filterColumn: 'usuario_id',
          filterValue: user.id,
          categoria: activeVehicleCategory,
          tipoLabel: formatVehicleCategoryLabel(activeVehicleCategory),
          placa: user.vehiculo_placa || 'Sin placa',
          marca: user.vehiculo_marca || '',
          modelo: user.vehiculo_modelo || '',
          color: user.vehiculo_color || '',
          anio: user.vehiculo_anio || '',
          estado_verificacion: user.estado_verificacion,
          motivo_rechazo: user.motivo_rechazo,
          placa_url: activeCategoryStorage.placa?.url || null,
          tarjeta_propiedad_url: activeCategoryStorage.tarjeta_propiedad?.url || null,
          soat_url: activeCategoryStorage.soat?.url || null,
          soat_vencimiento: user.soat_vencimiento || null,
          tecnomecanica_vencimiento: user.tecnomecanica_vencimiento || null,
          licencia_url: user.licencia_url,
          vehiculo_url: null,
          documentos: [],
          rawRow: user.raw_usuario || {},
        } satisfies DriverVehicleRecord,
      ];
    }
    return [];
  }, [
    activeVehicleCategory,
    groupedByCategory,
    hasCategoryStorageFiles,
    activeCategoryStorage,
    user,
  ]);

  const activeTabMeta = activeVehicleCategory
    ? VEHICLE_TABS.find((t) => t.id === activeVehicleCategory) || VEHICLE_TABS[0]
    : null;

  // Auto-sign internal kyc-documentos paths for all cards in active vehicle tab (guarded against re-signing loops)
  useEffect(() => {
    const cardsToSign = activeVehicles
      .flatMap((v) =>
        buildFiveCardsForVehicle(
          v,
          user,
          activeCategoryStorage,
          canonicalLicenseFile
        )
      )
      .filter((c) => {
        const candidate = c.rawPath || c.url || '';
        if (!candidate || /^data:image\//i.test(candidate)) return false;
        if (!extractKycStoragePath(candidate)) return false;
        return signedCandidatesRef.current[c.id] !== candidate;
      });

    if (cardsToSign.length === 0) return;

    let active = true;
    const pending: Record<string, boolean> = {};
    cardsToSign.forEach((c) => {
      const candidate = c.rawPath || c.url || '';
      signedCandidatesRef.current[c.id] = candidate;
      pending[c.id] = true;
    });
    setSigningIds((prev) => ({ ...prev, ...pending }));

    void Promise.allSettled(
      cardsToSign.map(async (card) => {
        const candidate = card.rawPath || card.url || '';
        const res = await resolveKycPhotoUrl(candidate);
        if (!active) return;
        if (res.url) {
          setResolvedUrls((prev) =>
            prev[card.id] === res.url ? prev : { ...prev, [card.id]: res.url }
          );
          setBrokenImages((prev) => {
            if (!prev[card.id]) return prev;
            const next = { ...prev };
            delete next[card.id];
            return next;
          });
        }
      })
    ).finally(() => {
      if (!active) return;
      setSigningIds((prev) => {
        const next = { ...prev };
        cardsToSign.forEach((c) => {
          delete next[c.id];
        });
        return next;
      });
    });

    return () => {
      active = false;
    };
  }, [activeVehicles, activeCategoryStorage, canonicalLicenseFile, user]);

  const handleImageError = async (card: VehicleCardItem, displayUrl: string | null) => {
    const candidate = card.rawPath || card.url || '';
    if (!retriedIds[card.id] && candidate && !/^data:image\//i.test(candidate)) {
      setRetriedIds((prev) => ({ ...prev, [card.id]: true }));
      setSigningIds((prev) => ({ ...prev, [card.id]: true }));
      try {
        const res = await resolveKycPhotoUrl(candidate, { forceSign: true });
        if (res.url && res.url !== displayUrl) {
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
    setBrokenImages((prev) => ({ ...prev, [card.id]: true }));
  };

  const handleToggleModality = async (modality: ModalityKey, enable: boolean) => {
    setFeedback(null);
    setTogglingModality(modality);
    try {
      const res = await toggleUserModalityStatus(user, modality, enable);
      if (onUserPatched) {
        onUserPatched(user.id, res.updatedUserPatch);
      }
      const modLabel =
        MODALITY_TABS.find((t) => t.id === modality)?.label || modality;
      setFeedback({
        type: 'success',
        text: enable
          ? `Modalidad "${modLabel}" habilitada y aprobada correctamente.`
          : `Modalidad "${modLabel}" deshabilitada correctamente.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo actualizar la modalidad: ${err.message}`
            : 'Error al cambiar el estado de la modalidad.',
      });
    } finally {
      setTogglingModality(null);
    }
  };

  const handleMoveToCategory = async (
    targetCategory: VehicleCategory,
    options?: {
      vehicleRowId?: string;
      rootStorageFiles?: ResolvedCanonicalKycFile[];
    }
  ) => {
    const key = `${options?.vehicleRowId || 'root'}:${targetCategory}`;
    setFeedback(null);
    setMovingTargetKey(key);
    try {
      const res = await moveVehicleOrStorageToCategory(user, targetCategory, options);
      if (options?.rootStorageFiles) {
        setRootUnassignedFiles([]);
        const refreshed = await resolveVehicleCategoryStorageFiles(
          user.id,
          targetCategory,
          true
        );
        setCategoryStorageFiles((prev) => ({
          ...prev,
          [targetCategory]: refreshed,
        }));
      }
      if (onUserPatched) {
        onUserPatched(user.id, res.updatedUserPatch);
      }
      setActiveModality(targetCategory);
      setFeedback({
        type: 'success',
        text: `Vehículo asignado a ${formatVehicleCategoryLabel(targetCategory)} correctamente.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo mover el vehículo: ${err.message}`
            : 'Error al reasignar categoría del vehículo.',
      });
    } finally {
      setMovingTargetKey(null);
    }
  };

  const handlePhotoDecision = async (
    card: VehicleCardItem,
    status: DocumentPhotoStatus,
    reason?: string
  ) => {
    setFeedback(null);
    setActionLoadingId(`${card.id}:${status}`);
    try {
      const result = await updateIndividualDocumentStatus(
        user,
        {
          fieldKey: card.fieldKey,
          slotKey: card.slotKey,
          label: card.title,
          sourceTable: card.sourceTable,
          vehicleRowId: card.vehicleRowId,
          vehicleCategory: card.vehicleCategory,
        },
        status,
        reason
      );

      if (onUserPatched) {
        onUserPatched(user.id, result.updatedUserPatch);
      }
      setCardRejectOpenId(null);
      setCardRejectReason('');
      setFeedback({
        type: 'success',
        text:
          status === 'aprobado'
            ? `"${card.title}" aprobado en ${activeTabMeta?.label || ''}.`
            : `"${card.title}" negado en ${activeTabMeta?.label || ''}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo actualizar "${card.title}": ${err.message}`
            : 'Error al actualizar el estado del documento.',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleSaveSoatExpiry = async (vehicleId: string) => {
    setFeedback(null);
    setSavingSoatId(vehicleId);
    try {
      const isRealRow =
        !vehicleId.startsWith('storage_') && !vehicleId.startsWith('usuarios_');
      const cleanDate = (soatExpiryByVehicle[vehicleId] || '').trim() || null;
      const result = await updateVehicleSoatExpiry(
        user,
        isRealRow ? vehicleId : undefined,
        cleanDate
      );
      if (onUserPatched) {
        onUserPatched(user.id, result.updatedUserPatch);
      }
      setVehicleHeaderData((prev) => {
        const cur = prev[vehicleId];
        if (!cur) return prev;
        return {
          ...prev,
          [vehicleId]: {
            ...cur,
            soat_vencimiento: cleanDate || '',
          },
        };
      });
      setFeedback({
        type: 'success',
        text: result.persisted
          ? `Fecha de vencimiento del SOAT guardada en ${result.updatedTables.join(' y ')}.`
          : 'Fecha de vencimiento del SOAT actualizada en pantalla.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo guardar el vencimiento del SOAT: ${err.message}`
            : 'Error al guardar fecha del SOAT.',
      });
    } finally {
      setSavingSoatId(null);
    }
  };

  const handleSaveLicenseExpiry = async () => {
    setFeedback(null);
    setSavingLicenseExpiry(true);
    try {
      const cleanDate = licenseExpiryInput.trim() || null;
      const result = await updateDriverLicenseExpiry(user, cleanDate);
      if (onUserPatched) {
        onUserPatched(user.id, { licencia_vencimiento: cleanDate });
      }
      setVehicleHeaderData((prev) => {
        const next: Record<string, VehicleHeaderFormState> = {};
        for (const [k, v] of Object.entries(prev)) {
          next[k] = { ...v, licencia_vencimiento: cleanDate || '' };
        }
        return next;
      });
      setFeedback({
        type: 'success',
        text: result.persisted
          ? `Fecha de vencimiento de licencia guardada en ${result.updatedTables.join(' y ')}.`
          : 'Vigencia de licencia actualizada en pantalla.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo guardar la vigencia de la licencia: ${err.message}`
            : 'Error al guardar fecha de licencia.',
      });
    } finally {
      setSavingLicenseExpiry(false);
    }
  };

  const handlePlateFileChange = async (
    vehicleId: string,
    category: VehicleCategory,
    placaLabel: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    setUploadingVehicleId(vehicleId);
    try {
      const isRealRow =
        !vehicleId.startsWith('storage_') &&
        !vehicleId.startsWith('usuarios_') &&
        !vehicleId.startsWith('empty_');
      const res = await uploadDriverPlatePhoto(user, file, {
        vehicleCategory: category,
        vehicleRowId: isRealRow ? vehicleId : undefined,
      });
      const cardId = `${vehicleId}:placa`;
      setResolvedUrls((prev) => ({ ...prev, [cardId]: res.signedUrl }));
      setBrokenImages((prev) => {
        const next = { ...prev };
        delete next[cardId];
        return next;
      });
      setCategoryStorageFiles((prev) => ({
        ...prev,
        [category]: {
          ...(prev[category] || {}),
          placa: {
            slotKey: 'placa',
            category: 'vehiculo',
            label: 'Foto de placa en vivo',
            subtitle: `Storage: ${res.storagePath}`,
            filename: res.storagePath.split('/').pop() || 'plate_photo.jpg',
            storagePath: res.storagePath,
            url: res.signedUrl,
          },
        },
      }));
      if (onUserPatched) {
        onUserPatched(user.id, res.updatedUserPatch);
      }
      setFeedback({
        type: 'success',
        text: `Foto de placa actualizada para ${formatVehicleCategoryLabel(category)} ${
          placaLabel && placaLabel !== 'Sin placa' ? placaLabel : ''
        }.`.trim(),
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo subir la foto de placa.',
      });
    } finally {
      setUploadingVehicleId(null);
    }
  };

  const handleVehicleHeaderChange = (
    vehicle: DriverVehicleRecord,
    field: keyof VehicleHeaderFormState,
    value: string
  ) => {
    setVehicleHeaderData((prev) => {
      const current =
        prev[vehicle.id] || extractPreloadedVehicleFields(vehicle, user);
      return {
        ...prev,
        [vehicle.id]: {
          ...current,
          [field]: value,
        },
      };
    });
    if (field === 'soat_vencimiento') {
      setSoatExpiryByVehicle((prev) => ({
        ...prev,
        [vehicle.id]: value,
      }));
    }
    if (field === 'licencia_vencimiento') {
      setLicenseExpiryInput(value);
    }
  };

  const handleSaveVehicleHeader = async (vehicle: DriverVehicleRecord) => {
    const current =
      vehicleHeaderData[vehicle.id] || extractPreloadedVehicleFields(vehicle, user);
    setSavingHeaderVehicleId(vehicle.id);
    setFeedback(null);
    setHeaderFeedbackByVehicle((prev) => {
      const next = { ...prev };
      delete next[vehicle.id];
      return next;
    });
    try {
      const cleanLicenseDate = current.licencia_vencimiento?.trim()
        ? current.licencia_vencimiento.trim()
        : null;
      const res = await updateVehicleHeaderDetails(user, vehicle.id, {
        placa: current.placa,
        marca: current.marca,
        modelo: current.modelo,
        color: current.color,
        soat_vencimiento: current.soat_vencimiento?.trim()
          ? current.soat_vencimiento.trim()
          : null,
        tecnomecanica_vencimiento: current.tecnomecanica_vencimiento?.trim()
          ? current.tecnomecanica_vencimiento.trim()
          : null,
        licencia_vencimiento: cleanLicenseDate,
        categoria: vehicle.categoria,
      });
      const nextPatchedUser: MoxiUser = { ...user, ...res.updatedUserPatch };
      if (onUserPatched) {
        onUserPatched(user.id, res.updatedUserPatch);
      }
      setLicenseExpiryInput(nextPatchedUser.licencia_vencimiento || cleanLicenseDate || '');
      const nextHeaders: Record<string, VehicleHeaderFormState> = {};
      const nextSoat: Record<string, string> = {};
      (nextPatchedUser.vehiculos_registrados || []).forEach((v) => {
        const preloaded = extractPreloadedVehicleFields(v, nextPatchedUser);
        nextHeaders[v.id] = preloaded;
        nextSoat[v.id] = preloaded.soat_vencimiento;
      });
      setVehicleHeaderData(nextHeaders);
      setSoatExpiryByVehicle(nextSoat);

      const successText =
        res.updatedTables.length > 0
          ? `Datos y vigencias guardados en ${res.updatedTables.join(' y ')}.`
          : 'Datos y vigencias guardados correctamente.';
      const targetKey = res.createdVehicleRow?.id || vehicle.id;
      setHeaderFeedbackByVehicle((prev) => ({
        ...prev,
        [vehicle.id]: { type: 'success', text: successText },
        [targetKey]: { type: 'success', text: successText },
      }));
      setFeedback({
        type: 'success',
        text: successText,
      });
    } catch (err) {
      const errorText =
        err instanceof Error
          ? err.message
          : 'No se pudieron guardar los datos y vigencias.';
      setHeaderFeedbackByVehicle((prev) => ({
        ...prev,
        [vehicle.id]: { type: 'error', text: errorText },
      }));
      setFeedback({
        type: 'error',
        text: errorText,
      });
    } finally {
      setSavingHeaderVehicleId(null);
    }
  };

  const handleVehiclePhotoFileChange = async (
    vehicleId: string,
    category: VehicleCategory,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFeedback(null);
    setUploadingVehicleId(`veh_${vehicleId}`);
    try {
      const isRealRow =
        !vehicleId.startsWith('storage_') &&
        !vehicleId.startsWith('usuarios_') &&
        !vehicleId.startsWith('empty_');
      const res = await uploadDriverVehiclePhoto(user, file, {
        vehicleCategory: category,
        vehicleRowId: isRealRow ? vehicleId : undefined,
      });
      const cardId = `${vehicleId}:vehiculo`;
      setResolvedUrls((prev) => ({ ...prev, [cardId]: res.signedUrl }));
      setBrokenImages((prev) => {
        const next = { ...prev };
        delete next[cardId];
        return next;
      });
      setCategoryStorageFiles((prev) => ({
        ...prev,
        [category]: {
          ...(prev[category] || {}),
          vehiculo: {
            slotKey: 'vehiculo',
            category: 'vehiculo',
            label: 'Foto del vehículo',
            subtitle: `Storage: ${res.storagePath}`,
            filename: res.storagePath.split('/').pop() || 'vehicle_photo.jpg',
            storagePath: res.storagePath,
            url: res.signedUrl,
          },
        },
      }));
      if (onUserPatched) {
        onUserPatched(user.id, res.updatedUserPatch);
      }
      setFeedback({
        type: 'success',
        text: `Fotografía del vehículo actualizada para ${formatVehicleCategoryLabel(category)}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'No se pudo subir la foto del vehículo.',
      });
    } finally {
      setUploadingVehicleId(null);
    }
  };

  const renderCategoryIcon = (category: VehicleCategory, className = 'h-4 w-4') => {
    if (category === 'moto') return <Bike className={className} />;
    if (category === 'taxi') return <CarTaxiFront className={className} />;
    return <Car className={className} />;
  };

  const licenseValidity = useMemo(
    () => evaluateDateValidity(licenseExpiryInput || user.licencia_vencimiento, 'licencia'),
    [licenseExpiryInput, user.licencia_vencimiento]
  );

  return (
    <section className="space-y-4">
      {/* 4 Modalities Status & Independent Enable/Disable Navigation Bar */}
      <div className="rounded-xl border border-white/10 bg-[#0B1120] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-white">
              Modalidades del usuario y estado independiente
            </h4>
            <p className="text-xs text-[#94A3B8]">
              Revisa qué perfiles tiene activos y aprobados, y habilita o deshabilita cada modalidad por separado.
            </p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Modalidades del usuario"
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4"
        >
          {MODALITY_TABS.map((tab) => {
            const status = getModalityStatus(tab.id);
            const badge = getModalityBadge(status);
            const isActive = activeModality === tab.id;
            const isEnabled = status === 'habilitado';
            const isBusy = togglingModality === tab.id;

            return (
              <div
                key={tab.id}
                className={`flex flex-col justify-between rounded-xl border p-3 transition ${
                  isActive
                    ? 'border-[#FACC15] bg-[#151E32]'
                    : 'border-white/10 bg-[#101829] hover:border-white/20'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    setActiveModality(tab.id);
                    setCardRejectOpenId(null);
                    setFeedback(null);
                  }}
                  className="text-left space-y-2 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-white">
                      <span aria-hidden="true">{tab.emoji}</span>
                      <span>{tab.label}</span>
                    </span>
                    {tab.id !== 'pasajero' && (
                      <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1] tabular-nums">
                        {groupedByCategory[tab.id].length}
                      </span>
                    )}
                  </div>

                  <span
                    className={`inline-flex w-full items-center justify-center rounded-md border px-2 py-1 text-[11px] font-semibold ${badge.className}`}
                  >
                    {badge.text}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={togglingModality !== null}
                  onClick={() => void handleToggleModality(tab.id, !isEnabled)}
                  className={`mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                    isEnabled
                      ? 'border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                      : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  }`}
                >
                  {isBusy ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : isEnabled ? (
                    <XCircle className="h-3 w-3" />
                  ) : (
                    <CheckCircle2 className="h-3 w-3" />
                  )}
                  {isEnabled ? 'Deshabilitar' : 'Habilitar / Aprobar'}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
            feedback.type === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/35 bg-red-500/10 text-red-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-red-400" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="underline opacity-75 hover:opacity-100 cursor-pointer"
          >
            Ocultar
          </button>
        </div>
      )}

      {/* Loose Unassigned Root Storage Files Selector ("Mover este vehículo a Carro / Moto / Taxi") */}
      {showUnassignedRootBanner && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h5 className="text-xs font-bold uppercase tracking-wide text-[#FACC15]">
                Archivos de vehículo sueltos en Storage sin categoría asignada (/{user.id}/)
              </h5>
              <p className="mt-0.5 text-xs text-amber-100/90">
                Se detectaron archivos generales en la raíz sin fila en <span className="font-mono">vehiculos_documentos</span>. No se asignaron a Moto automáticamente; elige a qué vehículo pertenecen:
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            {rootUnassignedFiles.map((f) => (
              <div
                key={f.storagePath}
                className="flex items-center gap-2.5 rounded-lg border border-white/10 bg-[#0B1120] p-2 pr-3"
              >
                <img
                  src={f.url}
                  alt={f.filename}
                  className="h-12 w-12 rounded object-cover bg-[#151E32]"
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">{f.label}</p>
                  <p className="font-mono text-[10px] text-[#94A3B8] truncate">
                    {f.filename}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-white">
              <ArrowRightLeft className="h-3.5 w-3.5 text-[#FACC15]" />
              Mover este vehículo a:
            </span>
            {VEHICLE_TABS.map((target) => {
              const isMoving = movingTargetKey === `root:${target.id}`;
              return (
                <button
                  key={target.id}
                  type="button"
                  disabled={movingTargetKey !== null}
                  onClick={() =>
                    void handleMoveToCategory(target.id, {
                      rootStorageFiles: rootUnassignedFiles,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#0B1120] px-3 py-1.5 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15] hover:text-[#0B1120] disabled:opacity-50 cursor-pointer"
                >
                  {isMoving ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <span>{target.emoji}</span>
                  )}
                  Mover a {target.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Selected Modality Content */}
      {activeModality === 'pasajero' ? (
        <div className="rounded-xl border border-white/10 bg-[#0B1120] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#FACC15]/15 text-[#FACC15]">
                <User className="h-5 w-5" />
              </div>
              <div>
                <h5 className="text-sm font-bold text-white">
                  🧍 Perfil de Pasajero
                </h5>
                <p className="text-xs text-[#94A3B8]">
                  Esta modalidad utiliza únicamente los 3 documentos personales de identidad mostrados en la sección superior (Selfie de perfil y Cédula frente/reverso).
                </p>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-semibold ${
                getModalityBadge(getModalityStatus('pasajero')).className
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {getModalityBadge(getModalityStatus('pasajero')).text}
            </span>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {activeVehicles.length === 0 && activeTabMeta ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/15 bg-[#0B1120] px-6 py-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-[#151E32] text-[#FACC15]">
                {renderCategoryIcon(activeTabMeta.id, 'h-5 w-5')}
              </div>
              <p className="mt-3 text-sm font-semibold text-white">
                {activeTabMeta.emoji} {activeTabMeta.emptyTitle}
              </p>
              <p className="mt-1 max-w-md text-xs text-[#94A3B8]">
                {activeTabMeta.emptySubtitle}
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <input
                  ref={(el) => {
                    fileInputRefs.current[`empty_veh_${activeTabMeta.id}`] = el;
                  }}
                  type="file"
                  accept="image/*"
                  onChange={(e) =>
                    void handleVehiclePhotoFileChange(
                      `empty_${activeTabMeta.id}`,
                      activeTabMeta.id,
                      e
                    )
                  }
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingVehicleId === `veh_empty_${activeTabMeta.id}`}
                  onClick={() =>
                    fileInputRefs.current[`empty_veh_${activeTabMeta.id}`]?.click()
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-[#151E32] px-3.5 py-2 text-xs font-semibold text-white transition hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-50 cursor-pointer"
                >
                  {uploadingVehicleId === `veh_empty_${activeTabMeta.id}` ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Subiendo foto...
                    </>
                  ) : (
                    <>
                      <Upload className="h-3.5 w-3.5" />
                      Subir foto de {activeTabMeta.label}
                    </>
                  )}
                </button>

                <input
                  ref={(el) => {
                    fileInputRefs.current[`empty_${activeTabMeta.id}`] = el;
                  }}
                  type="file"
                  accept="image/*"
                  onChange={(e) =>
                    void handlePlateFileChange(
                      `empty_${activeTabMeta.id}`,
                      activeTabMeta.id,
                      '',
                      e
                    )
                  }
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingVehicleId === `empty_${activeTabMeta.id}`}
                  onClick={() =>
                    fileInputRefs.current[`empty_${activeTabMeta.id}`]?.click()
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#FACC15]/12 px-3.5 py-2 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/22 disabled:opacity-50 cursor-pointer"
                >
                  {uploadingVehicleId === `empty_${activeTabMeta.id}` ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Subiendo foto de placa...
                    </>
                  ) : (
                    <>
                      <Upload className="h-3.5 w-3.5" />
                      Subir foto de placa para {activeTabMeta.label}
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {activeVehicles.map((vehicle) => {
                const statusMeta = getVehicleStatusMeta(vehicle.estado_verificacion);
                const cards = buildFiveCardsForVehicle(
                  vehicle,
                  user,
                  activeCategoryStorage,
                  canonicalLicenseFile
                );
                const currentHeader =
                  vehicleHeaderData[vehicle.id] ||
                  extractPreloadedVehicleFields(vehicle, user);
                const soatInputVal =
                  currentHeader.soat_vencimiento ||
                  soatExpiryByVehicle[vehicle.id] ||
                  '';
                const soatValidity = evaluateDateValidity(soatInputVal, 'soat');
                const headerSoatValidity = evaluateDateValidity(
                  currentHeader.soat_vencimiento,
                  'soat'
                );
                const headerTecnoValidity = evaluateDateValidity(
                  currentHeader.tecnomecanica_vencimiento,
                  'tecnomecanica'
                );
                const headerLicenseValidity = evaluateDateValidity(
                  currentHeader.licencia_vencimiento || user.licencia_vencimiento,
                  'licencia'
                );

                const renderValidityBadge = (
                  validity: ReturnType<typeof evaluateDateValidity>,
                  expiredWord: string
                ) => {
                  if (validity.state === 'vigente') {
                    return (
                      <span className="inline-flex w-fit items-center gap-1 rounded-md border border-emerald-500/45 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        ✅ Vigente · {validity.detail}
                      </span>
                    );
                  }
                  if (validity.state === 'vencida') {
                    return (
                      <span className="inline-flex w-fit items-center gap-1 rounded-md border border-red-500/45 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                        ⚠️ {expiredWord} · {validity.detail}
                      </span>
                    );
                  }
                  return (
                    <span className="inline-flex w-fit items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                      ⚠️ Sin fecha registrada
                    </span>
                  );
                };

                return (
                  <div
                    key={vehicle.id}
                    className="overflow-hidden rounded-xl border border-white/10 bg-[#0B1120]"
                  >
                    {/* Independent Vehicle Header + Move Category Selector */}
                    <div className="border-b border-white/10 bg-[#11192B] p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-3 min-w-0">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FACC15]/15 text-[#FACC15]">
                            {renderCategoryIcon(vehicle.categoria, 'h-4 w-4')}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-white">
                                {activeTabMeta?.emoji} {vehicle.tipoLabel}
                              </span>
                              <span
                                className={`inline-flex items-center rounded border px-2.5 py-0.5 font-mono text-xs font-bold tracking-wider uppercase ${
                                  currentHeader.placa
                                    ? 'border-[#0B1120] bg-[#FACC15] text-[#0B1120]'
                                    : 'border-white/15 bg-white/5 text-[#94A3B8]'
                                }`}
                              >
                                {currentHeader.placa || 'Sin placa'}
                              </span>
                              <span
                                className={`inline-flex items-center rounded border px-2 py-0.5 text-[10px] font-semibold ${statusMeta.className}`}
                              >
                                {statusMeta.label}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-[#94A3B8]">
                              {[
                                currentHeader.marca,
                                currentHeader.modelo,
                                vehicle.anio,
                                currentHeader.color,
                              ]
                                .filter(Boolean)
                                .join(' · ') || 'Detalles del vehículo'}
                            </p>
                          </div>
                        </div>

                        {/* Quick Move Vehicle Category Control */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8]">
                            <ArrowRightLeft className="h-3 w-3 text-[#FACC15]" />
                            Mover a:
                          </span>
                          {VEHICLE_TABS.filter((t) => t.id !== vehicle.categoria).map(
                            (target) => {
                              const isMoving =
                                movingTargetKey === `${vehicle.id}:${target.id}`;
                              return (
                                <button
                                  key={target.id}
                                  type="button"
                                  disabled={movingTargetKey !== null}
                                  onClick={() =>
                                    void handleMoveToCategory(target.id, {
                                      vehicleRowId: vehicle.id,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-[#0B1120] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition hover:border-[#FACC15]/50 hover:text-[#FACC15] disabled:opacity-50 cursor-pointer"
                                >
                                  {isMoving ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <span>{target.emoji}</span>
                                  )}
                                  {target.label}
                                </button>
                              );
                            }
                          )}
                        </div>
                      </div>

                      {/* 2. Panel unificado: Datos del Vehículo y 3 Vigencias (SOAT, Tecnomecánica y Licencia) */}
                      <div className="rounded-xl border border-white/[0.08] bg-[#0B1120]/90 p-4 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
                          <span className="text-xs font-bold uppercase tracking-wider text-[#FACC15]">
                            Datos del vehículo y vigencias del conductor
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                                headerSoatValidity.state === 'sin_fecha'
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                                  : headerSoatValidity.badgeClass
                              }`}
                            >
                              SOAT: {headerSoatValidity.state === 'vigente' ? '✅ Vigente' : headerSoatValidity.state === 'vencida' ? '⚠️ Vencido' : '⚠️ Sin fecha'}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                                headerTecnoValidity.state === 'sin_fecha'
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                                  : headerTecnoValidity.badgeClass
                              }`}
                            >
                              Tecnomecánica: {headerTecnoValidity.state === 'vigente' ? '✅ Vigente' : headerTecnoValidity.state === 'vencida' ? '⚠️ Vencida' : '⚠️ Sin fecha'}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-semibold ${
                                headerLicenseValidity.state === 'sin_fecha'
                                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                                  : headerLicenseValidity.badgeClass
                              }`}
                            >
                              Licencia: {headerLicenseValidity.state === 'vigente' ? '✅ Vigente' : headerLicenseValidity.state === 'vencida' ? '⚠️ Vencida' : '⚠️ Sin fecha'}
                            </span>
                          </div>
                        </div>

                        {/* Fila 1 (3 columnas): Placa, Marca, Modelo / Línea */}
                        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
                          <div className="flex flex-col gap-1.5">
                            <label className="text-[11px] font-semibold text-[#CBD5E1]">
                              Placa del vehículo
                            </label>
                            <input
                              type="text"
                              value={currentHeader.placa}
                              onChange={(e) =>
                                handleVehicleHeaderChange(
                                  vehicle,
                                  'placa',
                                  e.target.value.toUpperCase()
                                )
                              }
                              placeholder="Ej: TUL63E"
                              className="w-full rounded-lg border border-white/15 bg-[#151E32] px-3 py-2 font-mono text-xs font-bold text-white uppercase outline-none focus:border-[#FACC15]"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-[11px] font-semibold text-[#CBD5E1]">
                              Marca
                            </label>
                            <input
                              type="text"
                              value={currentHeader.marca}
                              onChange={(e) =>
                                handleVehicleHeaderChange(vehicle, 'marca', e.target.value)
                              }
                              placeholder="Ej: Akt"
                              className="w-full rounded-lg border border-white/15 bg-[#151E32] px-3 py-2 text-xs text-white outline-none focus:border-[#FACC15]"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-[11px] font-semibold text-[#CBD5E1]">
                              Modelo / Línea
                            </label>
                            <input
                              type="text"
                              value={currentHeader.modelo}
                              onChange={(e) =>
                                handleVehicleHeaderChange(vehicle, 'modelo', e.target.value)
                              }
                              placeholder="Ej: Nkd 125"
                              className="w-full rounded-lg border border-white/15 bg-[#151E32] px-3 py-2 text-xs text-white outline-none focus:border-[#FACC15]"
                            />
                          </div>
                        </div>

                        {/* Fila 2: Color a la izquierda + fila dedicada de 3 tarjetas de vigencia a la derecha */}
                        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12 items-stretch">
                          <div className="flex flex-col justify-between rounded-lg border border-white/10 bg-[#11192B]/70 p-3 lg:col-span-3">
                            <div className="flex flex-col gap-1.5">
                              <label className="text-[11px] font-semibold text-[#CBD5E1]">
                                Color del vehículo
                              </label>
                              <p className="text-[10px] text-[#94A3B8]">
                                Color principal registrado
                              </p>
                            </div>
                            <input
                              type="text"
                              value={currentHeader.color}
                              onChange={(e) =>
                                handleVehicleHeaderChange(vehicle, 'color', e.target.value)
                              }
                              placeholder="Ej: Negro"
                              className="mt-2 w-full rounded-lg border border-white/15 bg-[#151E32] px-3 py-2 text-xs text-white outline-none focus:border-[#FACC15]"
                            />
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-9">
                            {/* Tarjeta 1: Vencimiento SOAT */}
                            <div
                              className={`flex flex-col justify-between gap-2 rounded-lg border p-3 ${
                                headerSoatValidity.state === 'vigente'
                                  ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
                                  : headerSoatValidity.state === 'vencida'
                                  ? 'border-red-500/35 bg-red-500/[0.05]'
                                  : 'border-amber-500/25 bg-[#11192B]/70'
                              }`}
                            >
                              <div className="flex flex-col gap-1.5">
                                <label className="text-[11px] font-semibold text-[#CBD5E1] leading-tight">
                                  Vencimiento SOAT
                                </label>
                                {renderValidityBadge(headerSoatValidity, 'Vencido')}
                              </div>
                              <input
                                type="date"
                                aria-label="Vencimiento SOAT"
                                value={currentHeader.soat_vencimiento}
                                onChange={(e) =>
                                  handleVehicleHeaderChange(
                                    vehicle,
                                    'soat_vencimiento',
                                    e.target.value
                                  )
                                }
                                className="w-full rounded-lg border border-white/15 bg-[#151E32] px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
                              />
                            </div>

                            {/* Tarjeta 2: Vencimiento Tecnomecánica */}
                            <div
                              className={`flex flex-col justify-between gap-2 rounded-lg border p-3 ${
                                headerTecnoValidity.state === 'vigente'
                                  ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
                                  : headerTecnoValidity.state === 'vencida'
                                  ? 'border-red-500/35 bg-red-500/[0.05]'
                                  : 'border-amber-500/25 bg-[#11192B]/70'
                              }`}
                            >
                              <div className="flex flex-col gap-1.5">
                                <label className="text-[11px] font-semibold text-[#CBD5E1] leading-tight">
                                  Vencimiento Tecnomecánica
                                </label>
                                {renderValidityBadge(headerTecnoValidity, 'Vencida')}
                              </div>
                              <input
                                type="date"
                                aria-label="Vencimiento Tecnomecánica"
                                value={currentHeader.tecnomecanica_vencimiento}
                                onChange={(e) =>
                                  handleVehicleHeaderChange(
                                    vehicle,
                                    'tecnomecanica_vencimiento',
                                    e.target.value
                                  )
                                }
                                className="w-full rounded-lg border border-white/15 bg-[#151E32] px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
                              />
                            </div>

                            {/* Tarjeta 3: Vigencia Licencia de Conducción */}
                            <div
                              className={`flex flex-col justify-between gap-2 rounded-lg border p-3 ${
                                headerLicenseValidity.state === 'vigente'
                                  ? 'border-emerald-500/30 bg-emerald-500/[0.04]'
                                  : headerLicenseValidity.state === 'vencida'
                                  ? 'border-red-500/35 bg-red-500/[0.05]'
                                  : 'border-amber-500/25 bg-[#11192B]/70'
                              }`}
                            >
                              <div className="flex flex-col gap-1.5">
                                <label className="text-[11px] font-semibold text-[#CBD5E1] leading-tight">
                                  Vigencia Licencia de Conducción
                                </label>
                                {renderValidityBadge(headerLicenseValidity, 'Vencida')}
                              </div>
                              <input
                                type="date"
                                aria-label="Vigencia Licencia de Conducción"
                                value={currentHeader.licencia_vencimiento}
                                onChange={(e) =>
                                  handleVehicleHeaderChange(
                                    vehicle,
                                    'licencia_vencimiento',
                                    e.target.value
                                  )
                                }
                                className="w-full rounded-lg border border-white/15 bg-[#151E32] px-2.5 py-2 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
                              />
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col gap-2.5 pt-1">
                          {headerFeedbackByVehicle[vehicle.id] && (
                            <div
                              role="alert"
                              className={`flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium ${
                                headerFeedbackByVehicle[vehicle.id].type === 'success'
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                                  : 'border-red-500/40 bg-red-500/15 text-red-200'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                {headerFeedbackByVehicle[vehicle.id].type === 'success' ? (
                                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                                ) : (
                                  <XCircle className="h-4 w-4 shrink-0 text-red-400" />
                                )}
                                <span className="break-words">
                                  {headerFeedbackByVehicle[vehicle.id].text}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setHeaderFeedbackByVehicle((prev) => {
                                    const next = { ...prev };
                                    delete next[vehicle.id];
                                    return next;
                                  })
                                }
                                className="shrink-0 underline opacity-75 hover:opacity-100 cursor-pointer"
                              >
                                Cerrar
                              </button>
                            </div>
                          )}

                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={savingHeaderVehicleId === vehicle.id}
                              onClick={() => void handleSaveVehicleHeader(vehicle)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FACC15] px-4 py-2 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-50 cursor-pointer shadow"
                            >
                              {savingHeaderVehicleId === vehicle.id ? (
                                <>
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  Guardando datos y vigencias...
                                </>
                              ) : (
                                <>
                                  <Save className="h-3.5 w-3.5" />
                                  Guardar datos y vigencias
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Exact 5 Vehicle Documents Grid */}
                    <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
                      {cards.map((card) => {
                        const displayUrl = resolvedUrls[card.id] || card.url;
                        const isSigning = Boolean(signingIds[card.id]);
                        const isMissingOrBroken =
                          !displayUrl || Boolean(brokenImages[card.id]);
                        const pStatus = getPhotoStatusMeta(card.estado);
                        const isApproving = actionLoadingId === `${card.id}:aprobado`;
                        const isRejecting = actionLoadingId === `${card.id}:rechazado`;
                        const isRejectOpen = cardRejectOpenId === card.id;
                        const isUploadingPlate = uploadingVehicleId === vehicle.id;

                        return (
                          <div
                            key={card.id}
                            className={`flex flex-col overflow-hidden rounded-xl border bg-[#0E1629] ${
                              card.slotKey === 'licencia_frente' &&
                              licenseValidity.state === 'vencida'
                                ? 'border-red-500/45'
                                : card.slotKey === 'soat' &&
                                  soatValidity.state === 'vencida'
                                ? 'border-red-500/45'
                                : card.estado === 'aprobado'
                                ? 'border-emerald-500/30'
                                : card.estado === 'rechazado'
                                ? 'border-red-500/35'
                                : 'border-white/10'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2 border-b border-white/10 px-3.5 py-2.5">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${pStatus.className}`}
                                  >
                                    {pStatus.label}
                                  </span>
                                </div>
                                <p className="mt-1 text-xs font-semibold text-white truncate">
                                  {card.title}
                                </p>
                                <p className="text-[11px] text-[#94A3B8] truncate">
                                  {card.subtitle}
                                </p>
                              </div>
                              {!isMissingOrBroken && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setZoom(1);
                                    setRotation(0);
                                    setLightboxCard({ ...card, url: displayUrl });
                                  }}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-[#151E32] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] transition hover:border-[#FACC15]/50 hover:text-[#FACC15] cursor-pointer"
                                >
                                  <Maximize2 className="h-3 w-3" />
                                  Ampliar
                                </button>
                              )}
                            </div>

                            <div className="relative h-52 w-full bg-[#090E1A]">
                              {isSigning && !displayUrl ? (
                                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-[#94A3B8]">
                                  <Loader2 className="h-5 w-5 animate-spin text-[#FACC15]" />
                                  <span>Cargando...</span>
                                </div>
                              ) : !isMissingOrBroken && displayUrl ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setZoom(1);
                                    setRotation(0);
                                    setLightboxCard({ ...card, url: displayUrl });
                                  }}
                                  className="group relative h-full w-full cursor-zoom-in overflow-hidden"
                                >
                                  <img
                                    src={displayUrl}
                                    alt={`${card.title} — ${vehicle.tipoLabel} ${vehicle.placa}`}
                                    referrerPolicy="no-referrer"
                                    onError={() =>
                                      void handleImageError(card, displayUrl)
                                    }
                                    className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.03]"
                                  />
                                </button>
                              ) : (
                                <div className="flex h-full w-full flex-col items-center justify-center px-4 text-center">
                                  <ImageOff className="h-6 w-6 text-[#475569]" />
                                  <p className="mt-2 text-xs font-medium text-[#94A3B8]">
                                    Archivo no adjuntado aún
                                  </p>
                                </div>
                              )}
                            </div>

                            {card.slotKey === 'vehiculo' && (
                              <div className="border-t border-white/10 bg-[#0B1120] px-3 py-2">
                                <input
                                  ref={(el) => {
                                    fileInputRefs.current[`veh_${vehicle.id}`] = el;
                                  }}
                                  type="file"
                                  accept="image/*"
                                  onChange={(e) =>
                                    void handleVehiclePhotoFileChange(
                                      vehicle.id,
                                      vehicle.categoria,
                                      e
                                    )
                                  }
                                  className="hidden"
                                />
                                <button
                                  type="button"
                                  disabled={uploadingVehicleId === `veh_${vehicle.id}`}
                                  onClick={() =>
                                    fileInputRefs.current[`veh_${vehicle.id}`]?.click()
                                  }
                                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#FACC15]/12 px-3 py-1.5 text-[11px] font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/22 disabled:opacity-50 cursor-pointer"
                                >
                                  {uploadingVehicleId === `veh_${vehicle.id}` ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      Subiendo foto...
                                    </>
                                  ) : (
                                    <>
                                      <Upload className="h-3.5 w-3.5" />
                                      {isMissingOrBroken
                                        ? vehicle.categoria === 'moto'
                                          ? 'Subir foto de la moto'
                                          : 'Subir foto del vehículo'
                                        : vehicle.categoria === 'moto'
                                        ? 'Reemplazar foto de la moto'
                                        : 'Reemplazar foto del vehículo'}
                                    </>
                                  )}
                                </button>
                              </div>
                            )}

                            {card.slotKey === 'placa' && (
                              <div className="border-t border-white/10 bg-[#0B1120] px-3 py-2">
                                <input
                                  ref={(el) => {
                                    fileInputRefs.current[vehicle.id] = el;
                                  }}
                                  type="file"
                                  accept="image/*"
                                  onChange={(e) =>
                                    void handlePlateFileChange(
                                      vehicle.id,
                                      vehicle.categoria,
                                      vehicle.placa,
                                      e
                                    )
                                  }
                                  className="hidden"
                                />
                                <button
                                  type="button"
                                  disabled={isUploadingPlate}
                                  onClick={() =>
                                    fileInputRefs.current[vehicle.id]?.click()
                                  }
                                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#FACC15]/12 px-3 py-1.5 text-[11px] font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/22 disabled:opacity-50 cursor-pointer"
                                >
                                  {isUploadingPlate ? (
                                    <>
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      Subiendo foto...
                                    </>
                                  ) : (
                                    <>
                                      <Upload className="h-3.5 w-3.5" />
                                      {isMissingOrBroken
                                        ? 'Subir foto de placa'
                                        : 'Reemplazar foto de placa'}
                                    </>
                                  )}
                                </button>
                              </div>
                            )}

                            {/* Editable Expiration Date inside SOAT card */}
                            {card.slotKey === 'soat' && (
                              <div className="border-t border-white/10 bg-[#0B1120] px-3 py-2.5 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#CBD5E1]">
                                    <CalendarClock className="h-3.5 w-3.5 text-[#FACC15]" />
                                    Vigencia SOAT
                                  </span>
                                  <span
                                    className={`inline-flex items-center rounded border px-2 py-0.5 text-[10px] font-semibold ${soatValidity.badgeClass}`}
                                  >
                                    {soatValidity.label}
                                  </span>
                                </div>

                                <div className="flex items-center gap-2">
                                  <input
                                    type="date"
                                    aria-label="Fecha de vencimiento del SOAT"
                                    value={soatInputVal}
                                    onChange={(e) =>
                                      setSoatExpiryByVehicle((prev) => ({
                                        ...prev,
                                        [vehicle.id]: e.target.value,
                                      }))
                                    }
                                    className="flex-1 min-w-0 rounded-lg border border-white/10 bg-[#151E32] px-2.5 py-1 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
                                  />
                                  <button
                                    type="button"
                                    disabled={savingSoatId === vehicle.id}
                                    onClick={() => void handleSaveSoatExpiry(vehicle.id)}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#FACC15] px-2.5 py-1 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-50 cursor-pointer"
                                  >
                                    {savingSoatId === vehicle.id ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Save className="h-3 w-3" />
                                    )}
                                    Guardar
                                  </button>
                                </div>
                                <p className="text-[10px] text-[#94A3B8]">
                                  {soatValidity.detail}
                                </p>
                              </div>
                            )}

                            {/* Editable Expiration Date inside Driver License card */}
                            {card.slotKey === 'licencia_frente' && (
                              <div className="border-t border-white/10 bg-[#0B1120] px-3 py-2.5 space-y-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#CBD5E1]">
                                    <CalendarClock className="h-3.5 w-3.5 text-[#FACC15]" />
                                    Vigencia de licencia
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
                                    onChange={(e) =>
                                      setLicenseExpiryInput(e.target.value)
                                    }
                                    className="flex-1 min-w-0 rounded-lg border border-white/10 bg-[#151E32] px-2.5 py-1 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
                                  />
                                  <button
                                    type="button"
                                    disabled={savingLicenseExpiry}
                                    onClick={() => void handleSaveLicenseExpiry()}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#FACC15] px-2.5 py-1 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-50 cursor-pointer"
                                  >
                                    {savingLicenseExpiry ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Save className="h-3 w-3" />
                                    )}
                                    Guardar
                                  </button>
                                </div>
                                <p className="text-[10px] text-[#94A3B8]">
                                  {licenseValidity.detail}
                                </p>
                              </div>
                            )}

                            {card.estado === 'rechazado' && card.motivo_rechazo && (
                              <div className="border-t border-red-500/25 bg-red-500/10 px-3 py-1.5 text-[11px] text-red-200">
                                Motivo:{' '}
                                <span className="font-medium">
                                  {card.motivo_rechazo}
                                </span>
                              </div>
                            )}

                            <div className="mt-auto border-t border-white/[0.08] bg-[#101829] px-3 py-2 space-y-2">
                              <div className="grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  disabled={actionLoadingId !== null}
                                  onClick={() =>
                                    void handlePhotoDecision(card, 'aprobado')
                                  }
                                  className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                                    card.estado === 'aprobado'
                                      ? 'bg-emerald-500 text-[#0B1120]'
                                      : 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                  }`}
                                >
                                  {isApproving ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-3 w-3" />
                                  )}
                                  Aprobar
                                </button>

                                <button
                                  type="button"
                                  disabled={actionLoadingId !== null}
                                  onClick={() => {
                                    setCardRejectOpenId((prev) =>
                                      prev === card.id ? null : card.id
                                    );
                                    setCardRejectReason(card.motivo_rechazo || '');
                                  }}
                                  className={`inline-flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                                    card.estado === 'rechazado'
                                      ? 'bg-red-500 text-white'
                                      : 'border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20'
                                  }`}
                                >
                                  {isRejecting ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <XCircle className="h-3 w-3" />
                                  )}
                                  Negar
                                </button>
                              </div>

                              {isRejectOpen && (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    void handlePhotoDecision(
                                      card,
                                      'rechazado',
                                      cardRejectReason.trim() ||
                                        'Documento ilegible o incorrecto'
                                    );
                                  }}
                                  className="space-y-2 rounded-lg border border-red-500/30 bg-[#0B1120] p-2"
                                >
                                  <div className="flex flex-wrap gap-1">
                                    {PRESET_REJECTION_REASONS.slice(0, 3).map(
                                      (preset) => (
                                        <button
                                          key={preset}
                                          type="button"
                                          onClick={() => setCardRejectReason(preset)}
                                          className="rounded border border-white/10 bg-[#151E32] px-1.5 py-0.5 text-[10px] text-[#CBD5E1] hover:text-white cursor-pointer"
                                        >
                                          {preset}
                                        </button>
                                      )
                                    )}
                                  </div>
                                  <input
                                    type="text"
                                    value={cardRejectReason}
                                    onChange={(e) =>
                                      setCardRejectReason(e.target.value)
                                    }
                                    placeholder="Motivo del rechazo..."
                                    className="w-full rounded border border-white/10 bg-[#151E32] px-2 py-1 text-[11px] text-white placeholder-[#64748B] outline-none focus:border-red-400"
                                  />
                                  <div className="flex items-center justify-end gap-2">
                                    <button
                                      type="button"
                                      onClick={() => setCardRejectOpenId(null)}
                                      className="text-[10px] text-[#94A3B8] hover:text-white cursor-pointer"
                                    >
                                      Cancelar
                                    </button>
                                    <button
                                      type="submit"
                                      disabled={actionLoadingId !== null}
                                      className="rounded bg-red-500 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-red-600 cursor-pointer disabled:opacity-50"
                                    >
                                      Confirmar
                                    </button>
                                  </div>
                                </form>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Zoomable Lightbox for Vehicle & Driver License Documents */}
      {lightboxCard && lightboxCard.url && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Inspección de ${lightboxCard.title}`}
          className="fixed inset-0 z-50 flex flex-col bg-[#0B1120]/96 backdrop-blur-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-[#151E32] px-6 py-4">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[#FACC15]">
                {activeTabMeta?.emoji} {activeTabMeta?.label} · {user.nombre}
              </p>
              <h4 className="text-base font-bold text-white truncate">
                {lightboxCard.title}
              </h4>
            </div>
            <div className="flex items-center gap-2">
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
                onClick={() => setLightboxCard(null)}
                className="ml-1 inline-flex items-center gap-1 rounded-lg bg-[#FACC15] px-3.5 py-1.5 text-xs font-semibold text-[#0B1120] hover:bg-[#FDE047] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Cerrar
              </button>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center overflow-auto p-8">
            <img
              src={lightboxCard.url}
              alt={lightboxCard.title}
              referrerPolicy="no-referrer"
              style={{
                transform: `scale(${zoom}) rotate(${rotation}deg)`,
                transition: 'transform 150ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
              className="max-h-[75vh] max-w-full rounded-lg object-contain"
            />
          </div>
        </div>
      )}
    </section>
  );
};
