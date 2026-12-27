import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bike,
  Car,
  CarTaxiFront,
  CheckCircle2,
  Database,
  ImageOff,
  Loader2,
  Maximize2,
  RotateCw,
  Upload,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  detectVehicleCategoryFromRow,
  extractKycStoragePath,
  formatVehicleCategoryLabel,
  resolveKycPhotoUrl,
  resolveVehicleCategoryStorageFiles,
  updateIndividualDocumentStatus,
  uploadDriverPlatePhoto,
  type ResolvedCanonicalKycFile,
} from '../lib/moxiService';
import type {
  DocumentPhotoStatus,
  DriverVehicleRecord,
  KycDocumentSlotKey,
  MoxiUser,
  UserDocumentPhoto,
  VehicleCategory,
  VerificationStatus,
} from '../types/moxi';
import { PRESET_REJECTION_REASONS } from './UserDocumentsGallery';

interface DriverVehicleCategoriesProps {
  user: MoxiUser;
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
  vehicleRowId: string;
  vehicleCategory: VehicleCategory;
}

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
      'Cuando el conductor registre una motocicleta o suba documentos en /{userId}/moto/, aparecerán aquí su placa, tarjeta de propiedad y SOAT.',
  },
  {
    id: 'carro',
    emoji: '🚗',
    label: 'Carro',
    emptyTitle: 'Sin carro registrado para este conductor',
    emptySubtitle:
      'Cuando el conductor registre un automóvil particular o suba documentos en /{userId}/carro/, aparecerán en esta pestaña.',
  },
  {
    id: 'taxi',
    emoji: '🚕',
    label: 'Taxi',
    emptyTitle: 'Sin taxi registrado para este conductor',
    emptySubtitle:
      'Cuando el conductor registre un taxi o suba documentos en /{userId}/taxi/, su placa y documentos aparecerán aquí.',
  },
];

const PHOTO_COLUMN_KEY_RE =
  /(url|path|foto|photo|img|image|placa|plate|tarjeta|propiedad|transito|soat|licencia|pase|vehiculo|vehicle|moto|carro|selfie|cedula|avatar)/i;

function extractRawRowSummary(row: Record<string, unknown>, index: number): {
  key: string;
  rowId: string;
  ownerBinding: string;
  placa: string;
  tipoRaw: string;
  detectedCategory: VehicleCategory;
  photoRoutes: Array<{ column: string; value: string | null }>;
} {
  const rowId = String(row.id ?? row.vehiculo_id ?? `fila-${index + 1}`);
  const ownerCol = [
    'usuario_id',
    'user_id',
    'conductor_id',
    'propietario_id',
    'owner_id',
    'driver_id',
  ].find((c) => row[c] !== undefined && row[c] !== null && String(row[c]).trim() !== '');
  const ownerBinding = ownerCol ? `${ownerCol}: ${String(row[ownerCol])}` : 'Sin FK explícita';

  const placaRaw =
    row.placa ??
    row.vehiculo_placa ??
    row.placa_vehiculo ??
    row.plate ??
    row.matricula ??
    '';
  const placa = String(placaRaw || '').trim().toUpperCase() || 'Sin placa';

  const tipoVal =
    row.tipo_vehiculo ??
    row.vehiculo_tipo ??
    row.categoria ??
    row.categoria_vehiculo ??
    row.vehicle_type ??
    row.vehicle_category ??
    row.tipo ??
    '';
  const tipoRaw = String(tipoVal || '').trim() || 'No especificado';

  const detectedCategory = detectVehicleCategoryFromRow(row, placa);

  const photoRoutes: Array<{ column: string; value: string | null }> = [];
  for (const [col, val] of Object.entries(row)) {
    if (!PHOTO_COLUMN_KEY_RE.test(col)) continue;
    if (
      col === 'placa' ||
      col === 'vehiculo_placa' ||
      col === 'placa_vehiculo' ||
      col === 'plate' ||
      col === 'tipo_vehiculo' ||
      col === 'vehiculo_tipo' ||
      col === 'vehiculo_marca' ||
      col === 'vehiculo_modelo' ||
      col === 'vehiculo_color' ||
      col === 'vehiculo_anio'
    ) {
      continue;
    }
    const cleanVal =
      val === null || val === undefined || String(val).trim() === ''
        ? null
        : String(val).trim();
    if (
      cleanVal !== null ||
      /(?:_url|_path|placa|plate|tarjeta|propiedad|soat|licencia|vehiculo)/i.test(col)
    ) {
      photoRoutes.push({ column: col, value: cleanVal });
    }
  }

  return {
    key: `${rowId}-${index}`,
    rowId,
    ownerBinding,
    placa,
    tipoRaw,
    detectedCategory,
    photoRoutes,
  };
}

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
      label: 'Rechazado',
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

function buildCardsForVehicle(
  vehicle: DriverVehicleRecord,
  categoryStorageFiles: Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>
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
    defaultFieldKey: string
  ): VehicleCardItem => {
    const doc = findDoc(slotKey);
    const storageFile = categoryStorageFiles[slotKey];
    const url = doc?.url || fallbackUrl || storageFile?.url || null;
    const rawPath = doc?.rawPath || fallbackUrl || storageFile?.storagePath || null;
    return {
      id: `${vehicle.id}:${slotKey}`,
      slotKey,
      fieldKey: doc?.fieldKey || defaultFieldKey,
      sourceTable: doc?.sourceTable || (storageFile ? 'kyc-documentos' : 'vehiculos_documentos'),
      title,
      subtitle: storageFile && !doc?.url && !fallbackUrl ? `Storage: ${storageFile.storagePath}` : subtitle,
      url,
      rawPath,
      estado: doc?.estado ?? defaultStatus,
      motivo_rechazo: doc?.motivo_rechazo ?? null,
      vehicleRowId: vehicle.id,
      vehicleCategory: vehicle.categoria,
    };
  };

  const cards: VehicleCardItem[] = [
    makeSlotCard(
      'placa',
      'Foto de placa en vivo',
      `Verificación visual · ${vehicle.tipoLabel} ${vehicle.placa !== 'Sin placa' ? vehicle.placa : ''}`.trim(),
      vehicle.placa_url,
      'plate_photo_path'
    ),
    makeSlotCard(
      'tarjeta_propiedad',
      'Tarjeta / Licencia de tránsito',
      `Propiedad de ${vehicle.tipoLabel.toLowerCase()}`,
      vehicle.tarjeta_propiedad_url,
      'tarjeta_propiedad_url'
    ),
    makeSlotCard(
      'soat',
      'SOAT / Seguro',
      `Vigencia y póliza de ${vehicle.tipoLabel.toLowerCase()}`,
      vehicle.soat_url,
      'soat_url'
    ),
  ];

  // Include exterior vehicle photo or any extra document strictly attached to THIS vehicle row
  const extraDocs = vehicle.documentos.filter(
    (d) =>
      d.slotKey !== 'placa' &&
      d.slotKey !== 'tarjeta_propiedad' &&
      d.slotKey !== 'soat'
  );
  extraDocs.forEach((doc) => {
    cards.push({
      id: `${vehicle.id}:${doc.id}`,
      slotKey: doc.slotKey,
      fieldKey: doc.fieldKey,
      sourceTable: doc.sourceTable,
      title: doc.label,
      subtitle: doc.subtitle,
      url: doc.url || null,
      rawPath: doc.rawPath || doc.url || null,
      estado: doc.estado ?? defaultStatus,
      motivo_rechazo: doc.motivo_rechazo ?? null,
      vehicleRowId: vehicle.id,
      vehicleCategory: vehicle.categoria,
    });
  });

  return cards;
}

export const DriverVehicleCategories: React.FC<DriverVehicleCategoriesProps> = ({
  user,
  onUserPatched,
}) => {
  const vehicles = useMemo(
    () => user.vehiculos_registrados || [],
    [user.vehiculos_registrados]
  );

  const rawRowsSummary = useMemo(
    () => (user.raw_vehiculo_docs || []).map(extractRawRowSummary),
    [user.raw_vehiculo_docs]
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

  const primaryCategory: VehicleCategory = useMemo(() => {
    if (groupedByCategory.moto.length > 0) return 'moto';
    if (groupedByCategory.carro.length > 0) return 'carro';
    if (groupedByCategory.taxi.length > 0) return 'taxi';
    return 'moto';
  }, [groupedByCategory]);

  const [activeCategory, setActiveCategory] = useState<VehicleCategory>(primaryCategory);

  // Reset active category to first populated tab when switching driver
  useEffect(() => {
    if (groupedByCategory.moto.length > 0) setActiveCategory('moto');
    else if (groupedByCategory.carro.length > 0) setActiveCategory('carro');
    else if (groupedByCategory.taxi.length > 0) setActiveCategory('taxi');
    else setActiveCategory('moto');
    setResolvedUrls({});
    setBrokenImages({});
    setCategoryStorageFiles({});
    setCardRejectOpenId(null);
    setCardRejectReason('');
    setFeedback(null);
    setLightboxCard(null);
  }, [user.id]);

  const [categoryStorageFiles, setCategoryStorageFiles] = useState<
    Partial<Record<VehicleCategory, Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>>>
  >({});
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [signingIds, setSigningIds] = useState<Record<string, boolean>>({});
  const [retriedIds, setRetriedIds] = useState<Record<string, boolean>>({});

  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [uploadingVehicleId, setUploadingVehicleId] = useState<string | null>(null);
  const [cardRejectOpenId, setCardRejectOpenId] = useState<string | null>(null);
  const [cardRejectReason, setCardRejectReason] = useState('');
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [lightboxCard, setLightboxCard] = useState<VehicleCardItem | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Probe Storage (`{userId}/{category}/` and root fallback only on primaryCategory)
  useEffect(() => {
    let active = true;
    const includeRoot = activeCategory === primaryCategory;
    void resolveVehicleCategoryStorageFiles(user.id, activeCategory, includeRoot)
      .then((found) => {
        if (!active) return;
        setCategoryStorageFiles((prev) => ({
          ...prev,
          [activeCategory]: found,
        }));
      })
      .catch(() => {
        // Ignore transient Storage errors
      });

    return () => {
      active = false;
    };
  }, [user.id, activeCategory, primaryCategory]);

  const activeCategoryStorage = categoryStorageFiles[activeCategory] || {};
  const hasCategoryStorageFiles = Object.keys(activeCategoryStorage).length > 0;

  const activeVehicles = useMemo(() => {
    const realList = groupedByCategory[activeCategory];
    if (realList.length > 0) return realList;
    if (hasCategoryStorageFiles) {
      return [
        {
          id: `storage_${user.id}_${activeCategory}`,
          filterColumn: 'usuario_id',
          filterValue: user.id,
          categoria: activeCategory,
          tipoLabel: formatVehicleCategoryLabel(activeCategory),
          placa: 'Sin placa',
          marca: '',
          modelo: '',
          color: '',
          anio: '',
          estado_verificacion: user.estado_verificacion,
          motivo_rechazo: user.motivo_rechazo,
          placa_url: activeCategoryStorage.placa?.url || null,
          tarjeta_propiedad_url: activeCategoryStorage.tarjeta_propiedad?.url || null,
          soat_url: activeCategoryStorage.soat?.url || null,
          vehiculo_url: null,
          documentos: [],
          rawRow: {},
        } satisfies DriverVehicleRecord,
      ];
    }
    return [];
  }, [groupedByCategory, activeCategory, hasCategoryStorageFiles, activeCategoryStorage, user]);

  const activeTabMeta =
    VEHICLE_TABS.find((t) => t.id === activeCategory) || VEHICLE_TABS[0];

  // Auto-sign internal kyc-documentos paths for all vehicles in the active tab
  useEffect(() => {
    const cardsToSign = activeVehicles
      .flatMap((v) => buildCardsForVehicle(v, activeCategoryStorage))
      .filter((c) => {
        const candidate = c.rawPath || c.url || '';
        if (!candidate || /^data:image\//i.test(candidate)) return false;
        return Boolean(extractKycStoragePath(candidate));
      });

    if (cardsToSign.length === 0) return;

    let active = true;
    const pending: Record<string, boolean> = {};
    cardsToSign.forEach((c) => {
      pending[c.id] = true;
    });
    setSigningIds((prev) => ({ ...prev, ...pending }));

    void Promise.allSettled(
      cardsToSign.map(async (card) => {
        const candidate = card.rawPath || card.url || '';
        const res = await resolveKycPhotoUrl(candidate);
        if (!active) return;
        if (res.url) {
          setResolvedUrls((prev) => ({ ...prev, [card.id]: res.url }));
          setBrokenImages((prev) => {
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
  }, [activeVehicles, activeCategoryStorage]);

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
            ? `"${card.title}" aprobado en ${activeTabMeta.label}.`
            : `"${card.title}" negado en ${activeTabMeta.label}.`,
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
        !vehicleId.startsWith('storage_') && !vehicleId.startsWith('usuarios_');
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

  const renderCategoryIcon = (category: VehicleCategory, className = 'h-4 w-4') => {
    if (category === 'moto') return <Bike className={className} />;
    if (category === 'taxi') return <CarTaxiFront className={className} />;
    return <Car className={className} />;
  };

  return (
    <section className="space-y-4">
      {/* Real vehiculos_documentos Rows Summary for this exact userId */}
      <div className="rounded-xl border border-white/10 bg-[#0B1120] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-[#FACC15]" />
            <h4 className="text-xs font-bold uppercase tracking-wide text-white">
              Filas reales en vehiculos_documentos
            </h4>
          </div>
          <span
            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${
              rawRowsSummary.length > 0
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                : 'border-white/15 bg-white/5 text-[#94A3B8]'
            }`}
          >
            {rawRowsSummary.length} fila(s) vinculada(s) al ID {user.id}
          </span>
        </div>

        {rawRowsSummary.length === 0 ? (
          <p className="text-xs text-[#94A3B8]">
            No se encontraron filas en <span className="font-mono text-[#CBD5E1]">vehiculos_documentos</span> donde{' '}
            <span className="font-mono text-[#CBD5E1]">usuario_id / user_id</span> coincida con{' '}
            <span className="font-mono text-[#FACC15]">{user.id}</span>. Se mostrarán fotos si existen en{' '}
            <span className="font-mono text-[#CBD5E1]">kyc-documentos/{user.id}/</span>.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {rawRowsSummary.map((item) => (
              <div
                key={item.key}
                className="rounded-lg border border-white/10 bg-[#11192B] p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-xs font-bold uppercase ${
                        item.placa !== 'Sin placa'
                          ? 'border-[#0B1120] bg-[#FACC15] text-[#0B1120]'
                          : 'border-white/15 bg-white/5 text-[#94A3B8]'
                      }`}
                    >
                      {item.placa}
                    </span>
                    <span className="rounded border border-white/10 bg-[#0B1120] px-2 py-0.5 text-[11px] font-semibold text-white">
                      tipo_vehiculo: {item.tipoRaw} ({formatVehicleCategoryLabel(item.detectedCategory)})
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-[#94A3B8]">
                    {item.ownerBinding}
                  </span>
                </div>

                <div className="space-y-1 border-t border-white/[0.06] pt-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                    Rutas de fotos guardadas en esta fila:
                  </p>
                  {item.photoRoutes.length === 0 ? (
                    <p className="font-mono text-[10px] text-[#64748B]">
                      Sin columnas de foto registradas en esta fila
                    </p>
                  ) : (
                    <div className="max-h-24 overflow-y-auto space-y-0.5 pr-1">
                      {item.photoRoutes.map((pr) => (
                        <p
                          key={`${item.key}-${pr.column}`}
                          className="font-mono text-[10px] break-all leading-relaxed"
                        >
                          <span className="text-[#CBD5E1]">{pr.column}:</span>{' '}
                          <span className={pr.value ? 'text-emerald-300' : 'text-[#64748B]'}>
                            {pr.value ? pr.value : 'null'}
                          </span>
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3 Always-Visible Category Tabs (Moto, Carro, Taxi) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#101829] p-3.5">
        <div>
          <h4 className="text-sm font-bold text-white">
            Vehículos por categoría
          </h4>
          <p className="text-xs text-[#94A3B8]">
            Selecciona una categoría para revisar su placa, tarjeta de propiedad y SOAT por separado.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Categorías de vehículo del conductor"
          className="flex flex-wrap gap-1.5 rounded-xl border border-white/10 bg-[#0B1120] p-1.5"
        >
          {VEHICLE_TABS.map((tab) => {
            const count = groupedByCategory[tab.id].length;
            const isActive = activeCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  setActiveCategory(tab.id);
                  setCardRejectOpenId(null);
                  setFeedback(null);
                }}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#FACC15] text-[#0B1120] shadow-sm'
                    : 'text-[#CBD5E1] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                <span aria-hidden="true">{tab.emoji}</span>
                <span>{tab.label}</span>
                <span
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                    isActive
                      ? 'bg-[#0B1120]/15 text-[#0B1120]'
                      : count > 0
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-white/10 text-[#94A3B8]'
                  }`}
                >
                  {count}
                </span>
              </button>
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

      {activeVehicles.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/15 bg-[#0B1120] px-6 py-8 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-[#151E32] text-[#FACC15]">
            {renderCategoryIcon(activeCategory, 'h-5 w-5')}
          </div>
          <p className="mt-3 text-sm font-semibold text-white">
            {activeTabMeta.emoji} {activeTabMeta.emptyTitle}
          </p>
          <p className="mt-1 max-w-md text-xs text-[#94A3B8]">
            {activeTabMeta.emptySubtitle}
          </p>

          <div className="mt-4">
            <input
              ref={(el) => {
                fileInputRefs.current[`empty_${activeCategory}`] = el;
              }}
              type="file"
              accept="image/*"
              onChange={(e) =>
                void handlePlateFileChange(
                  `empty_${activeCategory}`,
                  activeCategory,
                  '',
                  e
                )
              }
              className="hidden"
            />
            <button
              type="button"
              disabled={uploadingVehicleId === `empty_${activeCategory}`}
              onClick={() => fileInputRefs.current[`empty_${activeCategory}`]?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#FACC15]/45 bg-[#FACC15]/12 px-3.5 py-2 text-xs font-semibold text-[#FACC15] transition hover:bg-[#FACC15]/22 disabled:opacity-50 cursor-pointer"
            >
              {uploadingVehicleId === `empty_${activeCategory}` ? (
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
            const cards = buildCardsForVehicle(vehicle, activeCategoryStorage);

            return (
              <div
                key={vehicle.id}
                className="overflow-hidden rounded-xl border border-white/10 bg-[#0B1120]"
              >
                {/* Independent Vehicle Header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#11192B] px-5 py-3.5">
                  <div className="flex flex-wrap items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#FACC15]/15 text-[#FACC15]">
                      {renderCategoryIcon(vehicle.categoria, 'h-4 w-4')}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-white">
                          {activeTabMeta.emoji} {vehicle.tipoLabel}
                        </span>
                        <span
                          className={`inline-flex items-center rounded border px-2.5 py-0.5 font-mono text-xs font-bold tracking-wider uppercase ${
                            vehicle.placa !== 'Sin placa'
                              ? 'border-[#0B1120] bg-[#FACC15] text-[#0B1120]'
                              : 'border-white/15 bg-white/5 text-[#94A3B8]'
                          }`}
                        >
                          {vehicle.placa}
                        </span>
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-[10px] font-semibold ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#94A3B8]">
                        {[vehicle.marca, vehicle.modelo, vehicle.anio, vehicle.color]
                          .filter(Boolean)
                          .join(' · ') || 'Sin detalles adicionales del vehículo'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Vehicle-Specific Document Cards */}
                <div className="grid grid-cols-1 gap-4 p-4 md:grid-cols-2 xl:grid-cols-3">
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
                          card.estado === 'aprobado'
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
                                onError={() => void handleImageError(card, displayUrl)}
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
                              onClick={() => fileInputRefs.current[vehicle.id]?.click()}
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

                        {card.estado === 'rechazado' && card.motivo_rechazo && (
                          <div className="border-t border-red-500/25 bg-red-500/10 px-3 py-1.5 text-[11px] text-red-200">
                            Motivo: <span className="font-medium">{card.motivo_rechazo}</span>
                          </div>
                        )}

                        <div className="mt-auto border-t border-white/[0.08] bg-[#101829] px-3 py-2 space-y-2">
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={actionLoadingId !== null}
                              onClick={() => void handlePhotoDecision(card, 'aprobado')}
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
                                  cardRejectReason.trim() || 'Documento ilegible o incorrecto'
                                );
                              }}
                              className="space-y-2 rounded-lg border border-red-500/30 bg-[#0B1120] p-2"
                            >
                              <div className="flex flex-wrap gap-1">
                                {PRESET_REJECTION_REASONS.slice(0, 3).map((preset) => (
                                  <button
                                    key={preset}
                                    type="button"
                                    onClick={() => setCardRejectReason(preset)}
                                    className="rounded border border-white/10 bg-[#151E32] px-1.5 py-0.5 text-[10px] text-[#CBD5E1] hover:text-white cursor-pointer"
                                  >
                                    {preset}
                                  </button>
                                ))}
                              </div>
                              <input
                                type="text"
                                value={cardRejectReason}
                                onChange={(e) => setCardRejectReason(e.target.value)}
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

      {/* Zoomable Lightbox for Vehicle Documents */}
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
                {activeTabMeta.emoji} {activeTabMeta.label} · {user.nombre}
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
