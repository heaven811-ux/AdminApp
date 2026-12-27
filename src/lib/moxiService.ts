import { getSupabaseClient, withTimeout } from './supabase';
import type {
  DocumentPhotoCategory,
  MoxiNotification,
  MoxiTrip,
  MoxiUser,
  UserDocumentPhoto,
  UserRole,
  VerificationStatus,
} from '../types/moxi';

type RawRow = Record<string, unknown>;

export const PRIMARY_ADMIN_EMAIL = 'heaven811@gmail.com';

const DOCUMENT_TABLE_CANDIDATES = [
  'vehiculos_documentos',
  'documentos',
  'vehiculos',
  'vehiculos_docs',
] as const;

interface PostgrestLikeError {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
}

interface DriverDocsRef {
  tableName: string;
  filterColumn: string;
  filterValue: string;
}

const driverDocsRefMap = new Map<string, DriverDocsRef[]>();

export function isPrimaryAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;
}

function isTableNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const code = (e.code || '').toUpperCase();
  const msg = (e.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache') ||
    msg.includes('does not exist')
  );
}

function formatPostgrestError(table: string, error: PostgrestLikeError): string {
  const parts = [
    `Error en tabla "${table}": ${error.message || 'Error desconocido de PostgREST'}`,
  ];
  if (error.code) parts.push(`(código ${error.code})`);
  if (error.details) parts.push(`— ${error.details}`);
  const formatted = parts.join(' ');
  console.error('[Moxi Supabase Error]', formatted, error);
  return formatted;
}

function isMissingColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const msg = (e.message || '').toLowerCase();
  return (
    e.code === '42703' ||
    e.code === 'PGRST204' ||
    msg.includes('column')
  );
}

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return fallback;
}

function asNullableString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value;
  return null;
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isTruthyFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return (
      v === 'true' ||
      v === '1' ||
      v === 't' ||
      v === 'si' ||
      v === 'sí' ||
      v === 'yes'
    );
  }
  return false;
}

function extractDateString(row: RawRow): string {
  const raw =
    row.created_at ??
    row.creado_en ??
    row.fecha ??
    row.fecha_creacion ??
    row.timestamp ??
    row.updated_at ??
    row.actualizado_en ??
    row.enviado_en;

  if (typeof raw === 'string' && raw.trim().length > 0) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return new Date(raw > 1e12 ? raw : raw * 1000).toISOString();
  }
  return new Date(0).toISOString();
}

function sortByDateDesc<T extends { created_at: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ta = Date.parse(a.created_at) || 0;
    const tb = Date.parse(b.created_at) || 0;
    return tb - ta;
  });
}

function normalizeRoleString(value: unknown): UserRole | null {
  const raw = asString(value, '').toLowerCase().trim();
  if (!raw) return null;
  if (
    raw === 'admin' ||
    raw === 'administrador' ||
    raw === 'administrator' ||
    raw === 'superadmin' ||
    raw === 'super_admin'
  ) {
    return 'admin';
  }
  if (raw === 'coordinador' || raw === 'coordinadora' || raw === 'coordinator') {
    return 'coordinador';
  }
  if (raw === 'moderador' || raw === 'moderadora' || raw === 'moderator') {
    return 'moderador';
  }
  if (raw === 'conductor' || raw === 'conductora' || raw === 'driver') {
    return 'conductor';
  }
  if (
    raw === 'pasajero' ||
    raw === 'pasajera' ||
    raw === 'passenger' ||
    raw === 'usuario' ||
    raw === 'user' ||
    raw === 'cliente'
  ) {
    return 'pasajero';
  }
  return null;
}

function extractAuthorizedRole(
  row: RawRow,
  authEmail?: string | null,
  defaultRole: UserRole = 'pasajero'
): UserRole {
  const rowEmail = asString(row.email ?? row.correo, '');
  if (isPrimaryAdminEmail(authEmail) || isPrimaryAdminEmail(rowEmail)) {
    return 'admin';
  }

  if (
    isTruthyFlag(row.is_admin) ||
    isTruthyFlag(row.es_admin) ||
    isTruthyFlag(row.admin)
  ) {
    return 'admin';
  }

  if (isTruthyFlag(row.is_coordinator) || isTruthyFlag(row.es_coordinador)) {
    return 'coordinador';
  }

  if (isTruthyFlag(row.is_moderator) || isTruthyFlag(row.es_moderador)) {
    return 'moderador';
  }

  const candidates = [
    row.rol,
    row.role,
    row.tipo,
    row.tipo_usuario,
    row.user_type,
    row.cargo,
    row.perfil,
  ];

  for (const candidate of candidates) {
    const parsed = normalizeRoleString(candidate);
    if (
      parsed &&
      (parsed === 'admin' || parsed === 'coordinador' || parsed === 'moderador')
    ) {
      return parsed;
    }
  }

  for (const candidate of candidates) {
    const parsed = normalizeRoleString(candidate);
    if (parsed) return parsed;
  }

  if (
    isTruthyFlag(row.es_conductor) ||
    isTruthyFlag(row.is_driver) ||
    Boolean(row.vehiculo_placa ?? row.placa ?? row.license_plate)
  ) {
    return 'conductor';
  }

  return defaultRole;
}

function normalizeVerification(row: RawRow): VerificationStatus {
  const raw = asString(
    row.estado_verificacion ??
      row.verification_status ??
      row.estado_documentos ??
      row.document_status ??
      row.approval_status ??
      row.estado_aprobacion ??
      row.estado,
    ''
  )
    .toLowerCase()
    .trim();

  if (raw === 'aprobado' || raw === 'approved' || raw === 'verificado') {
    return 'aprobado';
  }
  if (raw === 'rechazado' || raw === 'rejected') return 'rechazado';
  if (raw === 'en_revision' || raw === 'in_review' || raw === 'reviewing') {
    return 'en_revision';
  }
  if (raw === 'pendiente' || raw === 'pending') return 'pendiente';
  if (
    row.verificado === true ||
    row.verified === true ||
    row.aprobado === true ||
    row.is_approved === true
  ) {
    return 'aprobado';
  }
  return 'pendiente';
}

const IMAGE_FIELD_HINT_RE =
  /(foto|photo|url|img|imagen|image|avatar|selfie|rostro|licencia|license|pase|brevete|soat|seguro|poliza|tarjeta|propiedad|matricula|runt|cedula|dni|identidad|doc|documento|vehiculo|vehicle|moto|carro|placa|plate|frente|anverso|reverso|respaldo|back|front|tecnomecanica)/i;

const IMAGE_EXTENSION_RE =
  /\.(jpg|jpeg|png|webp|gif|bmp|avif|heic|svg)(\?.*)?$/i;

function getSupabasePublicBase(): string {
  const raw = import.meta.env.VITE_SUPABASE_URL;
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
}

function resolveCandidateImageUrl(rawValue: string, fieldKey: string): string | null {
  const trimmed = rawValue.trim();
  if (
    !trimmed ||
    trimmed === 'null' ||
    trimmed === 'undefined' ||
    trimmed === 'N/A' ||
    trimmed === '-'
  ) {
    return null;
  }

  // Reject obvious video or document non-image links only if not an image
  if (/^data:image\//i.test(trimmed)) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (/supabase\.co\/storage\//i.test(trimmed)) {
    return trimmed.startsWith('//') ? `https:${trimmed}` : `https://${trimmed.replace(/^\/+/, '')}`;
  }

  const baseUrl = getSupabasePublicBase();
  if (trimmed.startsWith('/storage/v1/')) {
    return baseUrl ? `${baseUrl}${trimmed}` : trimmed;
  }

  if (
    IMAGE_FIELD_HINT_RE.test(fieldKey) &&
    (IMAGE_EXTENSION_RE.test(trimmed) ||
      trimmed.includes('/storage/') ||
      (/^[a-z0-9_-]+\/.+/i.test(trimmed) && trimmed.includes('.')))
  ) {
    if (trimmed.startsWith('/')) {
      return baseUrl ? `${baseUrl}${trimmed}` : trimmed;
    }
    if (baseUrl) {
      return `${baseUrl}/storage/v1/object/public/${trimmed.replace(/^\/+/, '')}`;
    }
  }

  return null;
}

function formatReadableFieldName(fieldKey: string): string {
  return fieldKey
    .replace(/\[\d+\]/g, '')
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function classifyDocumentField(fieldKey: string): {
  category: DocumentPhotoCategory;
  label: string;
  subtitle: string;
} {
  const k = fieldKey.toLowerCase();
  const isBack = /(reverso|respaldo|back|trasera|dorso|posterior)/i.test(k);
  const isFront = /(frente|frontal|front|anverso|delantera)/i.test(k);

  if (/(selfie|rostro|face|verificacion_facial)/i.test(k)) {
    return {
      category: 'perfil',
      label: 'Selfie de verificación',
      subtitle: 'Identidad facial registrada',
    };
  }

  if (
    /(avatar|perfil|profile|picture|foto_usuario|photo_url)/i.test(k) &&
    !/(vehiculo|vehicle|moto|carro|placa|licencia|soat|tarjeta|cedula)/i.test(k)
  ) {
    return {
      category: 'perfil',
      label: 'Foto de perfil',
      subtitle: 'Imagen principal de la cuenta',
    };
  }

  if (/(licencia|license|pase|brevete|conduccion)/i.test(k)) {
    const sideLabel = isBack ? ' (Respaldo)' : isFront ? ' (Frente)' : '';
    return {
      category: 'licencia',
      label: `Licencia de conducción${sideLabel}`,
      subtitle: isBack
        ? 'Restricciones y categoría al respaldo'
        : 'Frente, categoría y vigencia',
    };
  }

  if (/(tarjeta|propiedad|matricula|ownership|property|runt)/i.test(k)) {
    const sideLabel = isBack ? ' (Respaldo)' : isFront ? ' (Frente)' : '';
    return {
      category: 'tarjeta_propiedad',
      label: `Tarjeta de propiedad / Matrícula${sideLabel}`,
      subtitle: 'Datos del vehículo y propietario',
    };
  }

  if (/(soat|seguro|poliza|insurance)/i.test(k)) {
    return {
      category: 'soat',
      label: 'Póliza SOAT / Seguro',
      subtitle: 'Vigencia y número de póliza',
    };
  }

  if (/(cedula|dni|identidad|id_card|ine|dpi|pasaporte|documento_id|cc_)/i.test(k)) {
    const sideLabel = isBack ? ' (Respaldo)' : isFront ? ' (Frente)' : '';
    return {
      category: 'identidad',
      label: `Cédula / Documento de identidad${sideLabel}`,
      subtitle: 'Documento oficial del usuario',
    };
  }

  if (/(placa|plate)/i.test(k)) {
    return {
      category: 'vehiculo',
      label: 'Foto de la placa / Vehículo',
      subtitle: 'Matrícula visible del vehículo',
    };
  }

  if (/(vehiculo|vehicle|moto|carro|auto|lateral|trasera|delantera)/i.test(k)) {
    return {
      category: 'vehiculo',
      label: 'Foto del vehículo / moto',
      subtitle: 'Vista del vehículo y placa',
    };
  }

  return {
    category: 'otro',
    label: formatReadableFieldName(fieldKey) || 'Documento adjunto',
    subtitle: 'Imagen detectada en expediente',
  };
}

function collectImagesFromValue(
  value: unknown,
  fieldKey: string,
  sourceTable: string,
  out: UserDocumentPhoto[],
  depth = 0
): void {
  if (value === null || value === undefined || depth > 2) return;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return;

    // Support serialized JSON object or array stored in a text column
    if (
      depth < 2 &&
      ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']')))
    ) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        collectImagesFromValue(parsed, fieldKey, sourceTable, out, depth + 1);
        return;
      } catch {
        // Not valid JSON; continue as string URL check
      }
    }

    const resolved = resolveCandidateImageUrl(trimmed, fieldKey);
    if (resolved) {
      const meta = classifyDocumentField(fieldKey);
      out.push({
        id: `${sourceTable}:${fieldKey}:${out.length}`,
        fieldKey,
        sourceTable,
        category: meta.category,
        label: meta.label,
        subtitle: meta.subtitle,
        url: resolved,
      });
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectImagesFromValue(
        item,
        `${fieldKey}_${index + 1}`,
        sourceTable,
        out,
        depth + 1
      );
    });
    return;
  }

  if (typeof value === 'object') {
    const obj = value as RawRow;
    for (const [subKey, subVal] of Object.entries(obj)) {
      collectImagesFromValue(
        subVal,
        fieldKey ? `${fieldKey}_${subKey}` : subKey,
        sourceTable,
        out,
        depth + 1
      );
    }
  }
}

export function extractUserDocumentPhotos(
  row: RawRow,
  sourceTable = 'usuarios'
): UserDocumentPhoto[] {
  const collected: UserDocumentPhoto[] = [];
  for (const [key, val] of Object.entries(row)) {
    collectImagesFromValue(val, key, sourceTable, collected, 0);
  }
  return deduplicateGalleryPhotos(collected);
}

function deduplicateGalleryPhotos(
  photos: UserDocumentPhoto[]
): UserDocumentPhoto[] {
  const seenUrls = new Set<string>();
  const result: UserDocumentPhoto[] = [];
  const categoryOrder: Record<DocumentPhotoCategory, number> = {
    perfil: 0,
    vehiculo: 1,
    licencia: 2,
    tarjeta_propiedad: 3,
    soat: 4,
    identidad: 5,
    otro: 6,
  };

  for (const photo of photos) {
    const cleanUrl = photo.url.trim();
    if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
    seenUrls.add(cleanUrl);
    result.push(photo);
  }

  return result.sort(
    (a, b) => categoryOrder[a.category] - categoryOrder[b.category]
  );
}

function firstPhotoUrlByPredicate(
  photos: UserDocumentPhoto[],
  predicate: (p: UserDocumentPhoto) => boolean
): string | null {
  const found = photos.find(predicate);
  return found ? found.url : null;
}

export function normalizeMoxiUser(
  row: RawRow,
  authEmail?: string | null,
  defaultRole: UserRole = 'pasajero',
  sourceTable = 'usuarios'
): MoxiUser {
  const calificacion = asNumber(
    row.calificacion ??
      row.rating ??
      row.puntuacion ??
      row.score ??
      row.stars ??
      row.estrellas ??
      row.promedio_calificacion,
    5.0
  );
  const rawStatus = asString(row.estado ?? row.status, '').toLowerCase().trim();
  const bloqueado =
    Boolean(
      row.bloqueado ??
        row.is_blocked ??
        row.blocked ??
        row.suspendido ??
        row.is_suspended ??
        false
    ) || rawStatus === 'bloqueado';

  const disponible =
    Boolean(
      row.disponible ??
        row.en_linea ??
        row.online ??
        row.is_online ??
        row.conectado ??
        row.is_available ??
        row.activo ??
        false
    ) ||
    rawStatus === 'disponible' ||
    rawStatus === 'online' ||
    rawStatus === 'conectado';

  const extractedGallery = extractUserDocumentPhotos(row, sourceTable);

  const avatarUrl =
    asNullableString(
      row.avatar_url ??
        row.foto_perfil ??
        row.foto_perfil_url ??
        row.selfie_url ??
        row.foto_selfie ??
        row.profile_photo_url ??
        row.photo_url ??
        row.avatar
    ) ?? firstPhotoUrlByPredicate(extractedGallery, (p) => p.category === 'perfil');

  const licenciaUrl =
    asNullableString(
      row.licencia_url ??
        row.licencia_frente_url ??
        row.foto_licencia ??
        row.foto_licencia_frente ??
        row.license_url ??
        row.license_front_url ??
        row.license_photo_url ??
        row.licencia
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.category === 'licencia' && !/reverso|respaldo|back/i.test(p.fieldKey)
    ) ??
    firstPhotoUrlByPredicate(extractedGallery, (p) => p.category === 'licencia');

  const licenciaReversoUrl =
    asNullableString(
      row.licencia_reverso_url ??
        row.licencia_respaldo_url ??
        row.foto_licencia_reverso ??
        row.foto_licencia_respaldo ??
        row.license_back_url
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.category === 'licencia' && /reverso|respaldo|back/i.test(p.fieldKey)
    );

  const soatUrl =
    asNullableString(
      row.soat_url ??
        row.foto_soat ??
        row.soat_photo_url ??
        row.seguro_url ??
        row.poliza_url ??
        row.soat
    ) ?? firstPhotoUrlByPredicate(extractedGallery, (p) => p.category === 'soat');

  const tarjetaUrl =
    asNullableString(
      row.tarjeta_propiedad_url ??
        row.foto_tarjeta_propiedad ??
        row.matricula_url ??
        row.foto_matricula ??
        row.ownership_card_url ??
        row.property_card_url ??
        row.tarjeta_propiedad
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.category === 'tarjeta_propiedad'
    );

  const vehiculoUrl =
    asNullableString(
      row.vehiculo_url ??
        row.foto_vehiculo ??
        row.foto_moto ??
        row.foto_placa ??
        row.vehicle_photo_url ??
        row.foto_carro ??
        row.vehiculo
    ) ?? firstPhotoUrlByPredicate(extractedGallery, (p) => p.category === 'vehiculo');

  const cedulaUrl =
    asNullableString(
      row.cedula_url ??
        row.foto_cedula ??
        row.documento_url ??
        row.foto_documento ??
        row.dni_url ??
        row.identidad_url
    ) ??
    firstPhotoUrlByPredicate(extractedGallery, (p) => p.category === 'identidad');

  return {
    id: asString(row.id ?? row.user_id ?? row.usuario_id),
    nombre: asString(
      row.nombre ?? row.full_name ?? row.name ?? row.username,
      isPrimaryAdminEmail(authEmail) ? 'Administrador Principal' : 'Usuario Moxi'
    ),
    email: asString(row.email ?? row.correo, authEmail || ''),
    telefono: asString(
      row.telefono ?? row.phone ?? row.celular ?? row.phone_number,
      'No registrado'
    ),
    rol: extractAuthorizedRole(row, authEmail, defaultRole),
    calificacion,
    bloqueado,
    disponible,
    latitud: asNullableNumber(
      row.latitud ?? row.lat ?? row.ubicacion_lat ?? row.latitude ?? row.current_lat
    ),
    longitud: asNullableNumber(
      row.longitud ??
        row.lng ??
        row.lon ??
        row.ubicacion_lng ??
        row.longitude ??
        row.current_lng
    ),
    estado_verificacion: normalizeVerification(row),
    motivo_rechazo: asNullableString(row.motivo_rechazo ?? row.rejection_reason),
    vehiculo_marca: asString(
      row.vehiculo_marca ?? row.marca_vehiculo ?? row.vehicle_make ?? row.marca,
      ''
    ),
    vehiculo_modelo: asString(
      row.vehiculo_modelo ?? row.modelo_vehiculo ?? row.vehicle_model ?? row.modelo,
      ''
    ),
    vehiculo_placa: asString(
      row.vehiculo_placa ?? row.placa ?? row.license_plate ?? row.plate,
      'Sin placa'
    ),
    vehiculo_color: asString(
      row.vehiculo_color ?? row.color_vehiculo ?? row.vehicle_color ?? row.color,
      ''
    ),
    avatar_url: avatarUrl,
    licencia_url: licenciaUrl,
    licencia_reverso_url: licenciaReversoUrl,
    soat_url: soatUrl,
    tarjeta_propiedad_url: tarjetaUrl,
    vehiculo_url: vehiculoUrl,
    cedula_url: cedulaUrl,
    documentos_galeria: extractedGallery,
    total_viajes: asNumber(
      row.total_viajes ?? row.viajes_completados ?? row.trips_count ?? row.total_rides,
      0
    ),
    created_at: extractDateString(row),
  };
}

export function normalizeMoxiTrip(row: RawRow): MoxiTrip {
  return {
    id: asString(row.id ?? row.viaje_id),
    estado: asString(row.estado ?? row.status, 'en_curso').toLowerCase().trim(),
    origen_texto: asString(
      row.origen_texto ??
        row.origen ??
        row.origin ??
        row.origin_address ??
        row.pickup_address ??
        row.direccion_origen ??
        row.punto_origen,
      'Punto de recogida'
    ),
    destino_texto: asString(
      row.destino_texto ??
        row.destino ??
        row.destination ??
        row.destination_address ??
        row.dropoff_address ??
        row.direccion_destino ??
        row.punto_destino,
      'Destino asignado'
    ),
    origen_lat: asNullableNumber(
      row.origen_lat ??
        row.origin_lat ??
        row.pickup_lat ??
        row.lat_origen ??
        row.start_lat ??
        row.latitud_origen
    ),
    origen_lng: asNullableNumber(
      row.origen_lng ??
        row.origin_lng ??
        row.pickup_lng ??
        row.lng_origen ??
        row.start_lng ??
        row.longitud_origen
    ),
    destino_lat: asNullableNumber(
      row.destino_lat ??
        row.destination_lat ??
        row.dropoff_lat ??
        row.lat_destino ??
        row.end_lat ??
        row.latitud_destino
    ),
    destino_lng: asNullableNumber(
      row.destino_lng ??
        row.destination_lng ??
        row.dropoff_lng ??
        row.lng_destino ??
        row.end_lng ??
        row.longitud_destino
    ),
    conductor_id: asNullableString(
      row.conductor_id ?? row.driver_id ?? row.chofer_id
    ),
    pasajero_id: asNullableString(
      row.pasajero_id ?? row.passenger_id ?? row.rider_id ?? row.usuario_id
    ),
    conductor_nombre: asString(
      row.conductor_nombre ?? row.driver_name ?? row.nombre_conductor,
      'Conductor asignado'
    ),
    pasajero_nombre: asString(
      row.pasajero_nombre ?? row.passenger_name ?? row.rider_name ?? row.nombre_pasajero,
      'Pasajero'
    ),
    vehiculo_placa: asString(row.vehiculo_placa ?? row.placa ?? row.plate, '—'),
    tarifa: asNullableNumber(
      row.tarifa ?? row.precio ?? row.fare ?? row.price ?? row.amount ?? row.costo
    ),
    created_at: extractDateString(row),
  };
}

export function normalizeNotification(row: RawRow): MoxiNotification {
  return {
    id: asString(row.id),
    titulo: asString(
      row.titulo ?? row.title ?? row.asunto ?? row.subject,
      'Comunicado Moxi'
    ),
    mensaje: asString(
      row.mensaje ?? row.message ?? row.contenido ?? row.body ?? row.texto,
      ''
    ),
    tipo:
      asString(row.tipo ?? row.type, 'masivo').toLowerCase() === 'directo' ||
      asString(row.tipo ?? row.type, '').toLowerCase() === 'direct'
        ? 'directo'
        : 'masivo',
    audiencia: asString(row.audiencia ?? row.audience ?? row.target, 'todos'),
    destinatario_id: asNullableString(
      row.destinatario_id ?? row.recipient_id ?? row.user_id ?? row.usuario_id
    ),
    destinatario_nombre: asNullableString(
      row.destinatario_nombre ?? row.recipient_name
    ),
    prioridad: (() => {
      const p = asString(row.prioridad ?? row.priority, 'informativo').toLowerCase();
      if (p === 'urgente' || p === 'urgent') return 'urgente';
      if (p === 'importante' || p === 'important') return 'importante';
      return 'informativo';
    })(),
    enviado_por: asString(
      row.enviado_por ?? row.sender_email ?? row.sent_by,
      'Centro de Control'
    ),
    created_at: extractDateString(row),
  };
}

function buildPrimaryAdminFallback(userId: string, email: string): MoxiUser {
  return {
    id: userId,
    nombre: 'Administrador Principal',
    email,
    telefono: 'No registrado',
    rol: 'admin',
    calificacion: 5.0,
    bloqueado: false,
    disponible: false,
    latitud: null,
    longitud: null,
    estado_verificacion: 'aprobado',
    motivo_rechazo: null,
    vehiculo_marca: '',
    vehiculo_modelo: '',
    vehiculo_placa: 'Sin placa',
    vehiculo_color: '',
    avatar_url: null,
    licencia_url: null,
    licencia_reverso_url: null,
    soat_url: null,
    tarjeta_propiedad_url: null,
    vehiculo_url: null,
    cedula_url: null,
    documentos_galeria: [],
    total_viajes: 0,
    created_at: new Date().toISOString(),
  };
}

export async function fetchUserProfileByAuth(
  userId: string,
  email?: string
): Promise<MoxiUser | null> {
  const supabase = getSupabaseClient();
  const cleanEmail = (email || '').trim().toLowerCase();
  const isRootAdmin = isPrimaryAdminEmail(cleanEmail);

  try {
    const { data: byId, error: byIdError } = await withTimeout(
      supabase.from('usuarios').select('*').eq('id', userId).limit(1).maybeSingle(),
      10000,
      'Consulta de perfil por id en usuarios'
    );

    if (byIdError) {
      throw new Error(formatPostgrestError('usuarios', byIdError));
    }

    if (byId) {
      return normalizeMoxiUser(byId as RawRow, cleanEmail);
    }

    if (cleanEmail) {
      const { data: byEmail, error: byEmailError } = await withTimeout(
        supabase
          .from('usuarios')
          .select('*')
          .ilike('email', cleanEmail)
          .limit(1)
          .maybeSingle(),
        10000,
        'Consulta de perfil por email en usuarios'
      );

      if (byEmailError && isMissingColumnError(byEmailError)) {
        const { data: byCorreo, error: byCorreoError } = await withTimeout(
          supabase
            .from('usuarios')
            .select('*')
            .ilike('correo', cleanEmail)
            .limit(1)
            .maybeSingle(),
          10000,
          'Consulta de perfil por correo en usuarios'
        );

        if (byCorreoError) {
          throw new Error(formatPostgrestError('usuarios', byCorreoError));
        }

        if (byCorreo) {
          return normalizeMoxiUser(byCorreo as RawRow, cleanEmail);
        }
      } else if (byEmailError) {
        throw new Error(formatPostgrestError('usuarios', byEmailError));
      } else if (byEmail) {
        return normalizeMoxiUser(byEmail as RawRow, cleanEmail);
      }
    }
  } catch (err) {
    if (isRootAdmin) {
      return buildPrimaryAdminFallback(userId, cleanEmail);
    }
    throw err;
  }

  if (isRootAdmin) {
    return buildPrimaryAdminFallback(userId, cleanEmail);
  }

  return null;
}

export async function fetchAllUsers(): Promise<{
  users: MoxiUser[];
  warnings: string[];
}> {
  const supabase = getSupabaseClient();
  const warnings: string[] = [];

  const [usuariosRes, ratingsRes, ...docTableResults] = await Promise.allSettled([
    withTimeout(
      supabase.from('usuarios').select('*'),
      10000,
      'Carga de tabla usuarios'
    ),
    withTimeout(
      supabase.from('calificaciones').select('*'),
      10000,
      'Carga de tabla calificaciones'
    ),
    ...DOCUMENT_TABLE_CANDIDATES.map((tableName) =>
      withTimeout(
        supabase.from(tableName).select('*'),
        10000,
        `Carga de tabla ${tableName}`
      )
    ),
  ]);

  if (usuariosRes.status === 'rejected') {
    throw usuariosRes.reason instanceof Error
      ? usuariosRes.reason
      : new Error('Error cargando tabla usuarios');
  }

  if (usuariosRes.value.error) {
    throw new Error(formatPostgrestError('usuarios', usuariosRes.value.error));
  }

  const userRows = (usuariosRes.value.data as RawRow[]) || [];
  const hasExplicitRatingInUsuarios = userRows.some(
    (r) =>
      r.calificacion !== undefined ||
      r.rating !== undefined ||
      r.puntuacion !== undefined ||
      r.score !== undefined
  );

  // Build lookup from calificaciones if available (ignore PGRST205 silently)
  const ratingBuckets = new Map<string, number[]>();
  if (ratingsRes.status === 'fulfilled') {
    if (ratingsRes.value.error) {
      if (!isTableNotFoundError(ratingsRes.value.error)) {
        warnings.push(
          formatPostgrestError('calificaciones', ratingsRes.value.error)
        );
      }
    } else {
      const ratingRows = (ratingsRes.value.data as RawRow[]) || [];
      for (const rRow of ratingRows) {
        const targetId = asString(
          rRow.calificado_id ??
            rRow.usuario_id ??
            rRow.conductor_id ??
            rRow.pasajero_id ??
            rRow.receptor_id ??
            rRow.user_id
        );
        const val = asNullableNumber(
          rRow.calificacion ??
            rRow.puntuacion ??
            rRow.rating ??
            rRow.estrellas ??
            rRow.stars ??
            rRow.score ??
            rRow.valor
        );
        if (targetId && val !== null) {
          const arr = ratingBuckets.get(targetId) || [];
          arr.push(val);
          ratingBuckets.set(targetId, arr);
        }
      }
    }
  } else {
    console.error('[Moxi Supabase Error] calificaciones:', ratingsRes.reason);
  }

  // Dynamically combine rows from existing document/vehicle tables
  // Silently skip any candidate table that returns PGRST205 / table not found
  const docsByUserId = new Map<string, Array<{ tableName: string; row: RawRow }>>();
  driverDocsRefMap.clear();

  DOCUMENT_TABLE_CANDIDATES.forEach((tableName, idx) => {
    const res = docTableResults[idx];
    if (!res) return;

    if (res.status === 'rejected') {
      console.warn(`[Moxi] Tabla opcional "${tableName}" omitida:`, res.reason);
      return;
    }

    if (res.value.error) {
      // Silently ignore PGRST205 / missing table so no red banner appears
      if (isTableNotFoundError(res.value.error)) {
        return;
      }
      warnings.push(formatPostgrestError(tableName, res.value.error));
      return;
    }

    const docRows = (res.value.data as RawRow[]) || [];
    for (const dRow of docRows) {
      const ownerCol =
        dRow.conductor_id !== undefined
          ? 'conductor_id'
          : dRow.usuario_id !== undefined
          ? 'usuario_id'
          : dRow.user_id !== undefined
          ? 'user_id'
          : 'id';
      const ownerId = asString(
        dRow.conductor_id ?? dRow.usuario_id ?? dRow.user_id ?? dRow.id
      );
      if (ownerId) {
        const list = docsByUserId.get(ownerId) || [];
        list.push({ tableName, row: dRow });
        docsByUserId.set(ownerId, list);

        const refs = driverDocsRefMap.get(ownerId) || [];
        refs.push({
          tableName,
          filterColumn: ownerCol,
          filterValue: ownerId,
        });
        driverDocsRefMap.set(ownerId, refs);
      }
    }
  });

  const usersById = new Map<string, MoxiUser>();

  for (const row of userRows) {
    const user = normalizeMoxiUser(row, null, 'pasajero', 'usuarios');
    const docEntries = docsByUserId.get(user.id) || [];
    const combinedGallery: UserDocumentPhoto[] = [...user.documentos_galeria];

    for (const { tableName, row: docRow } of docEntries) {
      const docNormalized = normalizeMoxiUser(
        docRow,
        null,
        'conductor',
        tableName
      );

      if (tableName !== 'documentos' && user.rol === 'pasajero') {
        user.rol = 'conductor';
      }

      user.vehiculo_marca = docNormalized.vehiculo_marca || user.vehiculo_marca;
      user.vehiculo_modelo =
        docNormalized.vehiculo_modelo || user.vehiculo_modelo;
      user.vehiculo_placa =
        docNormalized.vehiculo_placa !== 'Sin placa'
          ? docNormalized.vehiculo_placa
          : user.vehiculo_placa;
      user.vehiculo_color = docNormalized.vehiculo_color || user.vehiculo_color;

      user.avatar_url = user.avatar_url || docNormalized.avatar_url;
      user.licencia_url = docNormalized.licencia_url || user.licencia_url;
      user.licencia_reverso_url =
        docNormalized.licencia_reverso_url || user.licencia_reverso_url;
      user.soat_url = docNormalized.soat_url || user.soat_url;
      user.tarjeta_propiedad_url =
        docNormalized.tarjeta_propiedad_url || user.tarjeta_propiedad_url;
      user.vehiculo_url = docNormalized.vehiculo_url || user.vehiculo_url;
      user.cedula_url = docNormalized.cedula_url || user.cedula_url;

      combinedGallery.push(...docNormalized.documentos_galeria);

      if (
        docRow.estado_verificacion !== undefined ||
        docRow.verificado !== undefined ||
        docRow.aprobado !== undefined ||
        docRow.estado !== undefined
      ) {
        user.estado_verificacion = docNormalized.estado_verificacion;
      }
      user.motivo_rechazo = docNormalized.motivo_rechazo ?? user.motivo_rechazo;
    }

    user.documentos_galeria = deduplicateGalleryPhotos(combinedGallery);

    if (!hasExplicitRatingInUsuarios) {
      const scores = ratingBuckets.get(user.id);
      if (scores && scores.length > 0) {
        const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
        user.calificacion = Math.round(avg * 10) / 10;
      }
    }

    usersById.set(user.id, user);
  }

  return {
    users: sortByDateDesc(Array.from(usersById.values())),
    warnings,
  };
}

export async function fetchAllTrips(
  usersList: MoxiUser[] = []
): Promise<MoxiTrip[]> {
  const supabase = getSupabaseClient();

  const { data, error } = await withTimeout(
    supabase.from('viajes').select('*').limit(100),
    10000,
    'Carga de tabla viajes'
  );

  if (error) {
    throw new Error(formatPostgrestError('viajes', error));
  }

  const userNameMap = new Map(usersList.map((u) => [u.id, u]));
  const trips = ((data as RawRow[]) || []).map((row) => {
    const trip = normalizeMoxiTrip(row);
    if (trip.conductor_id && userNameMap.has(trip.conductor_id)) {
      const driver = userNameMap.get(trip.conductor_id)!;
      if (trip.conductor_nombre === 'Conductor asignado') {
        trip.conductor_nombre = driver.nombre;
      }
      if (trip.vehiculo_placa === '—' && driver.vehiculo_placa !== 'Sin placa') {
        trip.vehiculo_placa = driver.vehiculo_placa;
      }
    }
    if (
      trip.pasajero_id &&
      userNameMap.has(trip.pasajero_id) &&
      trip.pasajero_nombre === 'Pasajero'
    ) {
      trip.pasajero_nombre = userNameMap.get(trip.pasajero_id)!.nombre;
    }
    return trip;
  });

  return sortByDateDesc(trips);
}

export async function fetchOpenSupportTicketsCount(): Promise<{
  openCount: number;
  warning: string | null;
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await withTimeout(
    supabase.from('soporte_tickets').select('*'),
    10000,
    'Carga de tabla soporte_tickets'
  );

  if (error) {
    return {
      openCount: 0,
      warning: formatPostgrestError('soporte_tickets', error),
    };
  }

  const rows = (data as RawRow[]) || [];
  const openCount = rows.filter((r) => {
    const status = asString(r.estado ?? r.status, 'abierto')
      .toLowerCase()
      .trim();
    return (
      status !== 'cerrado' &&
      status !== 'resuelto' &&
      status !== 'closed' &&
      status !== 'resolved'
    );
  }).length;

  return { openCount, warning: null };
}

export async function unblockUserWithResetRating(userId: string): Promise<void> {
  const supabase = getSupabaseClient();

  const { error } = await withTimeout(
    supabase
      .from('usuarios')
      .update({
        bloqueado: false,
        calificacion: 2.0,
      })
      .eq('id', userId),
    10000,
    'Desbloqueo de usuario en usuarios'
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: altError } = await withTimeout(
        supabase
          .from('usuarios')
          .update({
            is_blocked: false,
            rating: 2.0,
          })
          .eq('id', userId),
        10000,
        'Desbloqueo de usuario (campos alternos)'
      );
      if (altError) {
        throw new Error(formatPostgrestError('usuarios', altError));
      }
      return;
    }
    throw new Error(formatPostgrestError('usuarios', error));
  }
}

export async function approveDriverAccount(driverId: string): Promise<void> {
  const supabase = getSupabaseClient();

  const { error } = await withTimeout(
    supabase
      .from('usuarios')
      .update({
        estado_verificacion: 'aprobado',
        motivo_rechazo: null,
      })
      .eq('id', driverId),
    10000,
    'Aprobación de conductor en usuarios'
  );

  if (error && isMissingColumnError(error)) {
    const { error: altError } = await withTimeout(
      supabase
        .from('usuarios')
        .update({ verificado: true })
        .eq('id', driverId),
      10000,
      'Aprobación de conductor (verificado)'
    );
    if (altError && !isMissingColumnError(altError)) {
      throw new Error(formatPostgrestError('usuarios', altError));
    }
  } else if (error) {
    throw new Error(formatPostgrestError('usuarios', error));
  }

  const docRefs = driverDocsRefMap.get(driverId) || [];
  for (const docRef of docRefs) {
    const { error: docErr } = await withTimeout(
      supabase
        .from(docRef.tableName)
        .update({
          estado_verificacion: 'aprobado',
          motivo_rechazo: null,
        })
        .eq(docRef.filterColumn, docRef.filterValue),
      10000,
      `Aprobación en ${docRef.tableName}`
    );
    if (docErr && isMissingColumnError(docErr)) {
      const { error: docAltErr } = await withTimeout(
        supabase
          .from(docRef.tableName)
          .update({ verificado: true })
          .eq(docRef.filterColumn, docRef.filterValue),
        10000,
        `Aprobación en ${docRef.tableName} (verificado)`
      );
      if (
        docAltErr &&
        !isMissingColumnError(docAltErr) &&
        !isTableNotFoundError(docAltErr)
      ) {
        throw new Error(formatPostgrestError(docRef.tableName, docAltErr));
      }
    } else if (docErr && !isTableNotFoundError(docErr)) {
      throw new Error(formatPostgrestError(docRef.tableName, docErr));
    }
  }
}

export async function rejectDriverAccount(
  driverId: string,
  reason: string
): Promise<void> {
  const supabase = getSupabaseClient();
  const cleanReason = reason.trim();

  const { error } = await withTimeout(
    supabase
      .from('usuarios')
      .update({
        estado_verificacion: 'rechazado',
        motivo_rechazo: cleanReason,
      })
      .eq('id', driverId),
    10000,
    'Rechazo de documentos en usuarios'
  );

  if (error && isMissingColumnError(error)) {
    const { error: altError } = await withTimeout(
      supabase
        .from('usuarios')
        .update({ verificado: false, motivo_rechazo: cleanReason })
        .eq('id', driverId),
      10000,
      'Rechazo de documentos (alterno)'
    );
    if (altError && !isMissingColumnError(altError)) {
      throw new Error(formatPostgrestError('usuarios', altError));
    }
  } else if (error) {
    throw new Error(formatPostgrestError('usuarios', error));
  }

  const docRefs = driverDocsRefMap.get(driverId) || [];
  for (const docRef of docRefs) {
    const { error: docErr } = await withTimeout(
      supabase
        .from(docRef.tableName)
        .update({
          estado_verificacion: 'rechazado',
          motivo_rechazo: cleanReason,
        })
        .eq(docRef.filterColumn, docRef.filterValue),
      10000,
      `Rechazo en ${docRef.tableName}`
    );
    if (docErr && isMissingColumnError(docErr)) {
      const { error: docAltErr } = await withTimeout(
        supabase
          .from(docRef.tableName)
          .update({ verificado: false, motivo_rechazo: cleanReason })
          .eq(docRef.filterColumn, docRef.filterValue),
        10000,
        `Rechazo en ${docRef.tableName} (alterno)`
      );
      if (
        docAltErr &&
        !isMissingColumnError(docAltErr) &&
        !isTableNotFoundError(docAltErr)
      ) {
        throw new Error(formatPostgrestError(docRef.tableName, docAltErr));
      }
    } else if (docErr && !isTableNotFoundError(docErr)) {
      throw new Error(formatPostgrestError(docRef.tableName, docErr));
    }
  }
}

export async function updateTeamMemberRole(
  userId: string,
  newRole: UserRole
): Promise<void> {
  const supabase = getSupabaseClient();

  const { error } = await withTimeout(
    supabase.from('usuarios').update({ rol: newRole }).eq('id', userId),
    10000,
    'Actualización de rol en usuarios'
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: roleErr } = await withTimeout(
        supabase.from('usuarios').update({ role: newRole }).eq('id', userId),
        10000,
        'Actualización de rol (usuarios.role)'
      );
      if (roleErr && isMissingColumnError(roleErr)) {
        const { error: tipoErr } = await withTimeout(
          supabase.from('usuarios').update({ tipo: newRole }).eq('id', userId),
          10000,
          'Actualización de rol (usuarios.tipo)'
        );
        if (tipoErr) throw new Error(formatPostgrestError('usuarios', tipoErr));
        return;
      }
      if (roleErr) throw new Error(formatPostgrestError('usuarios', roleErr));
      return;
    }
    throw new Error(formatPostgrestError('usuarios', error));
  }
}

export async function sendTeamPasswordResetEmail(email: string): Promise<void> {
  const normalizedEmail = email.trim();
  if (!normalizedEmail) {
    throw new Error('El integrante no tiene un correo electrónico válido.');
  }

  const supabase = getSupabaseClient();
  const { error } = await withTimeout(
    supabase.auth.resetPasswordForEmail(normalizedEmail, {
      redirectTo: window.location.origin,
    }),
    10000,
    'Envío de correo para crear o restablecer contraseña'
  );

  if (error) {
    throw new Error(error.message);
  }
}

export async function fetchNotifications(): Promise<{
  notifications: MoxiNotification[];
  missingTable: boolean;
}> {
  const supabase = getSupabaseClient();

  const { data, error } = await withTimeout(
    supabase.from('notificaciones').select('*').limit(100),
    10000,
    'Carga de tabla notificaciones'
  );

  if (error) {
    throw new Error(formatPostgrestError('notificaciones', error));
  }

  const normalized = ((data as RawRow[]) || []).map(normalizeNotification);
  return {
    notifications: sortByDateDesc(normalized),
    missingTable: false,
  };
}

export async function sendMoxiNotification(payload: {
  titulo: string;
  mensaje: string;
  tipo: 'masivo' | 'directo';
  audiencia: string;
  destinatario_id: string | null;
  destinatario_nombre: string | null;
  prioridad: 'informativo' | 'importante' | 'urgente';
  enviado_por: string;
}): Promise<MoxiNotification> {
  const supabase = getSupabaseClient();

  // Strictly inserts into notificaciones table without modifying approval/user status
  const { data, error } = await withTimeout(
    supabase
      .from('notificaciones')
      .insert([
        {
          titulo: payload.titulo.trim(),
          mensaje: payload.mensaje.trim(),
          tipo: payload.tipo,
          audiencia: payload.audiencia,
          destinatario_id: payload.destinatario_id,
          destinatario_nombre: payload.destinatario_nombre,
          prioridad: payload.prioridad,
          enviado_por: payload.enviado_por,
        },
      ])
      .select()
      .single(),
    10000,
    'Envío de comunicado en notificaciones'
  );

  if (error) {
    throw new Error(formatPostgrestError('notificaciones', error));
  }

  return normalizeNotification(data as RawRow);
}
