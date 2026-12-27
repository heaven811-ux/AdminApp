import { getSupabaseClient, withTimeout } from './supabase';
import type {
  DocumentPhotoCategory,
  MoxiNotification,
  MoxiTrip,
  MoxiUser,
  UserDetailsUpdatePayload,
  UserDocumentPhoto,
  UserRole,
  VerificationStatus,
} from '../types/moxi';

type RawRow = Record<string, unknown>;

export const PRIMARY_ADMIN_EMAIL = 'heaven811@gmail.com';
export const USERS_TABLE = 'usuarios';
export const VEHICLE_DOCS_TABLE = 'vehiculos_documentos';
export const TRIPS_TABLE = 'viajes';
export const NOTIFICATIONS_TABLE = 'notificaciones';

interface PostgrestLikeError {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
}

interface UserMutationRef {
  idColumn: string;
  idValue: string;
  rawRow: RawRow;
}

interface VehicleDocMutationRef {
  filterColumn: string;
  filterValue: string;
  rawRow: RawRow;
}

const userRefMap = new Map<string, UserMutationRef>();
const vehicleDocRefMap = new Map<string, VehicleDocMutationRef[]>();

export function isPrimaryAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;
}

function getSupabasePublicBase(): string {
  const raw = import.meta.env.VITE_SUPABASE_URL;
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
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

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function asNullableString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  return null;
}

function asNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(',', '.'));
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(',', '.'));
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
    row.fecha_registro ??
    row.fecha_creacion ??
    row.fecha ??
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

function detectPrimaryId(
  row: RawRow,
  fallbackIndex = 0
): { idColumn: string; idValue: string } {
  const candidates = [
    'id',
    'usuario_id',
    'user_id',
    'id_usuario',
    'auth_id',
    'uid',
    'uuid',
  ];

  for (const col of candidates) {
    const val = asString(row[col], '').trim();
    if (val) {
      return { idColumn: col, idValue: val };
    }
  }

  const email = asString(
    row.email ?? row.correo ?? row.correo_electronico,
    ''
  ).trim();
  if (email) {
    return { idColumn: row.email !== undefined ? 'email' : 'correo', idValue: email };
  }

  return { idColumn: 'id', idValue: `usuario_${fallbackIndex}` };
}

function extractDisplayName(row: RawRow, authEmail?: string | null): string {
  const direct = asString(
    row.nombre_completo ??
      row.nombre ??
      row.full_name ??
      row.display_name ??
      row.name ??
      row.username ??
      row.razon_social,
    ''
  ).trim();

  if (direct) return direct;

  const nombres = asString(row.nombres ?? row.first_name, '').trim();
  const apellidos = asString(row.apellidos ?? row.last_name, '').trim();
  const combined = `${nombres} ${apellidos}`.trim();
  if (combined) return combined;

  const email = asString(
    row.email ?? row.correo ?? row.correo_electronico ?? authEmail,
    ''
  ).trim();
  if (email) {
    return email.split('@')[0] || email;
  }

  return isPrimaryAdminEmail(authEmail)
    ? 'Administrador Principal'
    : 'Usuario Moxi';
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
  if (
    raw === 'conductor' ||
    raw === 'conductora' ||
    raw === 'driver' ||
    raw === 'chofer' ||
    raw === 'taxista' ||
    raw === 'socio' ||
    raw === 'socio_conductor'
  ) {
    return 'conductor';
  }
  if (
    raw === 'pasajero' ||
    raw === 'pasajera' ||
    raw === 'passenger' ||
    raw === 'usuario' ||
    raw === 'user' ||
    raw === 'cliente' ||
    raw === 'rider' ||
    raw === 'client'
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
  const rowEmail = asString(
    row.email ?? row.correo ?? row.correo_electronico,
    ''
  );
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
    Boolean(
      row.vehiculo_placa ??
        row.placa ??
        row.license_plate ??
        row.vehiculo_marca ??
        row.licencia_url ??
        row.foto_licencia ??
        row.soat_url ??
        row.foto_soat ??
        row.tarjeta_propiedad_url
    )
  ) {
    return 'conductor';
  }

  return defaultRole;
}

function normalizeVerification(row: RawRow): VerificationStatus {
  const raw = asString(
    row.estado_verificacion ??
      row.verification_status ??
      row.estado_aprobacion ??
      row.approval_status ??
      row.estado_documentos ??
      row.document_status ??
      row.estado_docs ??
      row.verificacion ??
      row.estado,
    ''
  )
    .toLowerCase()
    .trim();

  if (
    raw === 'aprobado' ||
    raw === 'aprobada' ||
    raw === 'approved' ||
    raw === 'verificado' ||
    raw === 'verificada' ||
    raw === 'verified'
  ) {
    return 'aprobado';
  }
  if (raw === 'rechazado' || raw === 'rechazada' || raw === 'rejected') {
    return 'rechazado';
  }
  if (
    raw === 'en_revision' ||
    raw === 'revision' ||
    raw === 'in_review' ||
    raw === 'reviewing'
  ) {
    return 'en_revision';
  }
  if (raw === 'pendiente' || raw === 'pending') return 'pendiente';
  if (
    isTruthyFlag(row.verificado) ||
    isTruthyFlag(row.verified) ||
    isTruthyFlag(row.aprobado) ||
    isTruthyFlag(row.is_approved) ||
    isTruthyFlag(row.documentos_aprobados)
  ) {
    return 'aprobado';
  }
  return 'pendiente';
}

const IMAGE_FIELD_HINT_RE =
  /(foto|photo|url|img|imagen|image|avatar|selfie|rostro|licencia|license|pase|brevete|soat|seguro|poliza|tarjeta|propiedad|matricula|runt|cedula|dni|identidad|doc|documento|vehiculo|vehicle|moto|carro|placa|plate|frente|anverso|reverso|respaldo|back|front|tecnomecanica)/i;

const IMAGE_EXTENSION_RE =
  /\.(jpg|jpeg|png|webp|gif|bmp|avif|heic|svg)(\?.*)?$/i;

function resolveCandidateImageUrl(
  rawValue: string,
  fieldKey: string
): string | null {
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

  if (/^data:image\//i.test(trimmed)) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (/supabase\.co\/storage\//i.test(trimmed)) {
    return trimmed.startsWith('//')
      ? `https:${trimmed}`
      : `https://${trimmed.replace(/^\/+/, '')}`;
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

  if (
    /(cedula|dni|identidad|id_card|ine|dpi|pasaporte|documento_id|cc_)/i.test(k)
  ) {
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
        // Continue treating as plain string URL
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
  sourceTable = USERS_TABLE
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
  sourceTable = USERS_TABLE,
  fallbackIndex = 0
): MoxiUser {
  const { idColumn, idValue } = detectPrimaryId(row, fallbackIndex);

  const calificacion = asNumber(
    row.calificacion ??
      row.calificacion_promedio ??
      row.promedio_calificacion ??
      row.rating ??
      row.rating_avg ??
      row.average_rating ??
      row.avg_rating ??
      row.puntuacion ??
      row.score ??
      row.stars ??
      row.estrellas ??
      row.valoracion ??
      row.nota,
    5.0
  );

  const rawStatus = asString(row.estado ?? row.status, '').toLowerCase().trim();
  const bloqueado =
    isTruthyFlag(
      row.bloqueado ??
        row.is_blocked ??
        row.blocked ??
        row.suspendido ??
        row.is_suspended ??
        row.baneado ??
        false
    ) ||
    rawStatus === 'bloqueado' ||
    rawStatus === 'suspendido';

  const disponible =
    isTruthyFlag(
      row.disponible ??
        row.available ??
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
    rawStatus === 'conectado' ||
    rawStatus === 'activo' ||
    rawStatus === 'active';

  const extractedGallery = extractUserDocumentPhotos(row, sourceTable);

  const avatarUrl =
    asNullableString(
      row.avatar_url ??
        row.foto_perfil ??
        row.foto_perfil_url ??
        row.profile_photo_url ??
        row.photo_url ??
        row.foto ??
        row.avatar
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.category === 'perfil' && !/selfie|rostro|face/i.test(p.fieldKey)
    );

  const selfieUrl =
    asNullableString(
      row.selfie_url ??
        row.foto_selfie ??
        row.selfie ??
        row.verificacion_facial_url ??
        row.foto_rostro
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => /selfie|rostro|face/i.test(p.fieldKey)
    );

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
      (p) =>
        p.category === 'licencia' && !/reverso|respaldo|back/i.test(p.fieldKey)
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
      (p) =>
        p.category === 'licencia' && /reverso|respaldo|back/i.test(p.fieldKey)
    );

  const soatUrl =
    asNullableString(
      row.soat_url ??
        row.foto_soat ??
        row.soat_photo_url ??
        row.seguro_url ??
        row.poliza_url ??
        row.soat
    ) ??
    firstPhotoUrlByPredicate(extractedGallery, (p) => p.category === 'soat');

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
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.category === 'vehiculo'
    );

  const cedulaUrl =
    asNullableString(
      row.cedula_url ??
        row.foto_cedula ??
        row.documento_url ??
        row.foto_documento ??
        row.dni_url ??
        row.identidad_url
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.category === 'identidad'
    );

  return {
    id: idValue,
    id_column: idColumn,
    has_vehiculo_doc: sourceTable === VEHICLE_DOCS_TABLE,
    vehiculo_doc_filter_column: null,
    vehiculo_doc_filter_value: null,
    nombre: extractDisplayName(row, authEmail),
    email: asString(
      row.email ?? row.correo ?? row.correo_electronico ?? row.user_email ?? row.mail,
      authEmail || ''
    ),
    telefono: asString(
      row.telefono ??
        row.phone ??
        row.celular ??
        row.movil ??
        row.whatsapp ??
        row.phone_number ??
        row.tel,
      'No registrado'
    ),
    rol: extractAuthorizedRole(row, authEmail, defaultRole),
    calificacion,
    bloqueado,
    disponible,
    latitud: asNullableNumber(
      row.latitud ??
        row.lat ??
        row.ubicacion_lat ??
        row.latitude ??
        row.current_lat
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
    motivo_rechazo: asNullableString(
      row.motivo_rechazo ??
        row.rejection_reason ??
        row.razon_rechazo ??
        row.observaciones
    ),
    vehiculo_marca: asString(
      row.vehiculo_marca ??
        row.marca_vehiculo ??
        row.vehicle_make ??
        row.marca ??
        row.brand ??
        row.make,
      ''
    ),
    vehiculo_modelo: asString(
      row.vehiculo_modelo ??
        row.modelo_vehiculo ??
        row.vehicle_model ??
        row.modelo ??
        row.model ??
        row.linea,
      ''
    ),
    vehiculo_placa: asString(
      row.vehiculo_placa ??
        row.placa ??
        row.license_plate ??
        row.plate ??
        row.matricula,
      'Sin placa'
    ),
    vehiculo_color: asString(
      row.vehiculo_color ??
        row.color_vehiculo ??
        row.vehicle_color ??
        row.color,
      ''
    ),
    vehiculo_tipo: asString(
      row.tipo_vehiculo ??
        row.vehiculo_tipo ??
        row.vehicle_type ??
        row.categoria_vehiculo,
      ''
    ),
    vehiculo_anio: asString(
      row.vehiculo_anio ?? row.anio ?? row.ano ?? row.year,
      ''
    ),
    avatar_url: avatarUrl,
    selfie_url: selfieUrl,
    licencia_url: licenciaUrl,
    licencia_reverso_url: licenciaReversoUrl,
    soat_url: soatUrl,
    tarjeta_propiedad_url: tarjetaUrl,
    vehiculo_url: vehiculoUrl,
    cedula_url: cedulaUrl,
    documentos_galeria: extractedGallery,
    total_viajes: asNumber(
      row.total_viajes ??
        row.viajes_completados ??
        row.trips_count ??
        row.total_rides,
      0
    ),
    created_at: extractDateString(row),
    raw_usuario: sourceTable === USERS_TABLE ? row : {},
    raw_vehiculo_doc: sourceTable === VEHICLE_DOCS_TABLE ? row : null,
  };
}

export function normalizeMoxiTrip(row: RawRow): MoxiTrip {
  return {
    id: asString(row.id ?? row.viaje_id),
    estado: asString(row.estado ?? row.status, 'en_curso')
      .toLowerCase()
      .trim(),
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
      row.pasajero_nombre ??
        row.passenger_name ??
        row.rider_name ??
        row.nombre_pasajero,
      'Pasajero'
    ),
    vehiculo_placa: asString(row.vehiculo_placa ?? row.placa ?? row.plate, '—'),
    tarifa: asNullableNumber(
      row.tarifa ??
        row.precio ??
        row.fare ??
        row.price ??
        row.amount ??
        row.costo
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
      const p = asString(
        row.prioridad ?? row.priority,
        'informativo'
      ).toLowerCase();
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
    id_column: 'id',
    has_vehiculo_doc: false,
    vehiculo_doc_filter_column: null,
    vehiculo_doc_filter_value: null,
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
    vehiculo_tipo: '',
    vehiculo_anio: '',
    avatar_url: null,
    selfie_url: null,
    licencia_url: null,
    licencia_reverso_url: null,
    soat_url: null,
    tarjeta_propiedad_url: null,
    vehiculo_url: null,
    cedula_url: null,
    documentos_galeria: [],
    total_viajes: 0,
    created_at: new Date().toISOString(),
    raw_usuario: {},
    raw_vehiculo_doc: null,
  };
}

export function getActiveSyncTables(): {
  userTables: string[];
  tripTable: string;
} {
  return {
    userTables: [USERS_TABLE],
    tripTable: TRIPS_TABLE,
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
    const idCandidates = ['id', 'usuario_id', 'user_id'];
    for (const col of idCandidates) {
      const { data: row, error } = await withTimeout(
        supabase
          .from(USERS_TABLE)
          .select('*')
          .eq(col, userId)
          .limit(1)
          .maybeSingle(),
        8000,
        `Consulta de perfil por ${col} en ${USERS_TABLE}`
      );

      if (error && !isMissingColumnError(error)) {
        throw new Error(formatPostgrestError(USERS_TABLE, error));
      }
      if (row) {
        return normalizeMoxiUser(row as RawRow, cleanEmail, 'pasajero', USERS_TABLE);
      }
    }

    if (cleanEmail) {
      const emailCandidates = ['email', 'correo', 'correo_electronico'];
      for (const col of emailCandidates) {
        const { data: row, error } = await withTimeout(
          supabase
            .from(USERS_TABLE)
            .select('*')
            .ilike(col, cleanEmail)
            .limit(1)
            .maybeSingle(),
          8000,
          `Consulta de perfil por ${col} en ${USERS_TABLE}`
        );

        if (error && !isMissingColumnError(error)) {
          throw new Error(formatPostgrestError(USERS_TABLE, error));
        }
        if (row) {
          return normalizeMoxiUser(
            row as RawRow,
            cleanEmail,
            'pasajero',
            USERS_TABLE
          );
        }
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

/**
 * Queries usuarios and vehiculos_documentos directly with select('*') and no
 * SQL filters or .order(), joining them via usuario_id or user_id.
 */
export async function fetchAllUsers(): Promise<{
  users: MoxiUser[];
  warnings: string[];
}> {
  const supabase = getSupabaseClient();
  const warnings: string[] = [];

  const [usuariosRes, docsRes, ratingsRes] = await Promise.allSettled([
    withTimeout(
      supabase.from(USERS_TABLE).select('*'),
      10000,
      `Carga directa de ${USERS_TABLE}`
    ),
    withTimeout(
      supabase.from(VEHICLE_DOCS_TABLE).select('*'),
      10000,
      `Carga directa de ${VEHICLE_DOCS_TABLE}`
    ),
    withTimeout(
      supabase.from('calificaciones').select('*'),
      10000,
      'Carga opcional de calificaciones'
    ),
  ]);

  if (usuariosRes.status === 'rejected') {
    throw usuariosRes.reason instanceof Error
      ? usuariosRes.reason
      : new Error(`Error cargando tabla ${USERS_TABLE}`);
  }

  if (usuariosRes.value.error) {
    throw new Error(
      formatPostgrestError(USERS_TABLE, usuariosRes.value.error)
    );
  }

  const userRows = (usuariosRes.value.data as RawRow[]) || [];
  const docRows: RawRow[] = [];

  if (docsRes.status === 'fulfilled') {
    if (docsRes.value.error) {
      if (!isTableNotFoundError(docsRes.value.error)) {
        warnings.push(
          formatPostgrestError(VEHICLE_DOCS_TABLE, docsRes.value.error)
        );
      }
    } else if (Array.isArray(docsRes.value.data)) {
      docRows.push(...(docsRes.value.data as RawRow[]));
    }
  } else {
    console.error(`[Moxi Supabase Error] ${VEHICLE_DOCS_TABLE}:`, docsRes.reason);
  }

  console.info(
    `[Moxi Sync] ${USERS_TABLE}: ${userRows.length} registros · ${VEHICLE_DOCS_TABLE}: ${docRows.length} registros`,
    {
      usuariosColumns: userRows[0] ? Object.keys(userRows[0]) : [],
      vehiculosDocsColumns: docRows[0] ? Object.keys(docRows[0]) : [],
    }
  );

  // Optional ratings lookup (ignore PGRST205 silently)
  const ratingBuckets = new Map<string, number[]>();
  if (ratingsRes.status === 'fulfilled') {
    if (ratingsRes.value.error) {
      if (!isTableNotFoundError(ratingsRes.value.error)) {
        warnings.push(
          formatPostgrestError('calificaciones', ratingsRes.value.error)
        );
      }
    } else {
      const rRows = (ratingsRes.value.data as RawRow[]) || [];
      for (const rRow of rRows) {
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
  }

  // Index vehiculos_documentos rows by usuario_id, user_id, conductor_id, id_usuario, id, or email
  const docsByOwnerKey = new Map<string, Array<{ filterColumn: string; filterValue: string; row: RawRow }>>();
  vehicleDocRefMap.clear();

  for (const dRow of docRows) {
    const ownerCol =
      dRow.usuario_id !== undefined && dRow.usuario_id !== null
        ? 'usuario_id'
        : dRow.user_id !== undefined && dRow.user_id !== null
        ? 'user_id'
        : dRow.conductor_id !== undefined && dRow.conductor_id !== null
        ? 'conductor_id'
        : dRow.id_usuario !== undefined && dRow.id_usuario !== null
        ? 'id_usuario'
        : 'id';

    const filterValue = asString(dRow[ownerCol], '').trim();
    const recordKeys = new Set<string>();
    ['usuario_id', 'user_id', 'conductor_id', 'id_usuario', 'profile_id', 'id'].forEach(
      (k) => {
        const v = asString(dRow[k], '').trim();
        if (v) recordKeys.add(v);
      }
    );
    ['email', 'correo'].forEach((k) => {
      const v = asString(dRow[k], '').trim().toLowerCase();
      if (v) recordKeys.add(`email:${v}`);
    });

    const entry = {
      filterColumn: ownerCol,
      filterValue,
      row: dRow,
    };

    recordKeys.forEach((key) => {
      const list = docsByOwnerKey.get(key) || [];
      if (!list.some((item) => item.row === dRow)) {
        list.push(entry);
        docsByOwnerKey.set(key, list);
      }
    });
  }

  userRefMap.clear();
  const users: MoxiUser[] = userRows.map((row, idx) => {
    const user = normalizeMoxiUser(row, null, 'pasajero', USERS_TABLE, idx);
    userRefMap.set(user.id, {
      idColumn: user.id_column,
      idValue: user.id,
      rawRow: row,
    });

    // Collect every candidate lookup key for this user to cross-join vehiculos_documentos
    const candidateKeys: string[] = [user.id];
    ['id', 'usuario_id', 'user_id', 'id_usuario', 'auth_id', 'uid'].forEach(
      (k) => {
        const v = asString(row[k], '').trim();
        if (v && !candidateKeys.includes(v)) candidateKeys.push(v);
      }
    );
    if (user.email) {
      candidateKeys.push(`email:${user.email.trim().toLowerCase()}`);
    }

    const matchedEntries: Array<{ filterColumn: string; filterValue: string; row: RawRow }> = [];
    for (const key of candidateKeys) {
      const hits = docsByOwnerKey.get(key) || [];
      for (const hit of hits) {
        if (!matchedEntries.some((m) => m.row === hit.row)) {
          matchedEntries.push(hit);
        }
      }
    }

    const combinedGallery: UserDocumentPhoto[] = [...user.documentos_galeria];

    if (matchedEntries.length > 0) {
      user.has_vehiculo_doc = true;
      user.vehiculo_doc_filter_column = matchedEntries[0].filterColumn;
      user.vehiculo_doc_filter_value = matchedEntries[0].filterValue;
      user.raw_vehiculo_doc = matchedEntries[0].row;

      vehicleDocRefMap.set(
        user.id,
        matchedEntries.map((m) => ({
          filterColumn: m.filterColumn,
          filterValue: m.filterValue,
          rawRow: m.row,
        }))
      );

      for (const entry of matchedEntries) {
        const docNormalized = normalizeMoxiUser(
          entry.row,
          null,
          'conductor',
          VEHICLE_DOCS_TABLE
        );

        // Keep admin/coordinator/moderator intact; promote pasajero with vehicle doc to conductor
        if (user.rol === 'pasajero') {
          user.rol = 'conductor';
        }

        user.vehiculo_marca =
          docNormalized.vehiculo_marca || user.vehiculo_marca;
        user.vehiculo_modelo =
          docNormalized.vehiculo_modelo || user.vehiculo_modelo;
        user.vehiculo_placa =
          docNormalized.vehiculo_placa !== 'Sin placa'
            ? docNormalized.vehiculo_placa
            : user.vehiculo_placa;
        user.vehiculo_color =
          docNormalized.vehiculo_color || user.vehiculo_color;
        user.vehiculo_tipo = docNormalized.vehiculo_tipo || user.vehiculo_tipo;
        user.vehiculo_anio = docNormalized.vehiculo_anio || user.vehiculo_anio;

        user.avatar_url = user.avatar_url || docNormalized.avatar_url;
        user.selfie_url = user.selfie_url || docNormalized.selfie_url;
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
          entry.row.estado_verificacion !== undefined ||
          entry.row.verification_status !== undefined ||
          entry.row.estado_aprobacion !== undefined ||
          entry.row.estado_documentos !== undefined ||
          entry.row.verificado !== undefined ||
          entry.row.aprobado !== undefined ||
          entry.row.estado !== undefined
        ) {
          user.estado_verificacion = docNormalized.estado_verificacion;
        }
        user.motivo_rechazo =
          docNormalized.motivo_rechazo ?? user.motivo_rechazo;
      }
    }

    user.documentos_galeria = deduplicateGalleryPhotos(combinedGallery);

    const hasExplicitRating =
      row.calificacion !== undefined ||
      row.calificacion_promedio !== undefined ||
      row.promedio_calificacion !== undefined ||
      row.rating !== undefined ||
      row.rating_avg !== undefined ||
      row.puntuacion !== undefined ||
      row.score !== undefined ||
      row.estrellas !== undefined ||
      row.stars !== undefined;

    if (!hasExplicitRating) {
      const scores = ratingBuckets.get(user.id);
      if (scores && scores.length > 0) {
        const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
        user.calificacion = Math.round(avg * 10) / 10;
      }
    }

    return user;
  });

  return {
    users: sortByDateDesc(users),
    warnings,
  };
}

export async function fetchAllTrips(
  usersList: MoxiUser[] = []
): Promise<MoxiTrip[]> {
  const supabase = getSupabaseClient();

  const { data, error } = await withTimeout(
    supabase.from(TRIPS_TABLE).select('*').limit(100),
    10000,
    `Carga de tabla ${TRIPS_TABLE}`
  );

  if (error) {
    if (isTableNotFoundError(error)) {
      return [];
    }
    throw new Error(formatPostgrestError(TRIPS_TABLE, error));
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
    if (isTableNotFoundError(error)) {
      return { openCount: 0, warning: null };
    }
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

/**
 * Picks matching column names that exist in the real Supabase row so updates
 * write to actual schema columns instead of failing with PGRST204/42703.
 */
function pickExistingColumnPatch(
  rawRow: RawRow,
  fieldGroups: Array<{ candidates: string[]; value: unknown }>
): RawRow {
  const keys = Object.keys(rawRow);
  const patch: RawRow = {};
  for (const group of fieldGroups) {
    if (group.value === undefined) continue;
    const match = group.candidates.find((c) => keys.includes(c));
    if (match) {
      patch[match] = group.value;
    }
  }
  return patch;
}

async function applySafeRowUpdate(
  table: string,
  filterCol: string,
  filterVal: string,
  rawRow: RawRow,
  fieldGroups: Array<{ candidates: string[]; value: unknown }>,
  fallbackPatch: RawRow,
  label: string
): Promise<boolean> {
  const supabase = getSupabaseClient();
  const smartPatch = pickExistingColumnPatch(rawRow, fieldGroups);
  const patchToSend =
    Object.keys(smartPatch).length > 0 ? smartPatch : fallbackPatch;

  if (Object.keys(patchToSend).length === 0) return false;

  const { error } = await withTimeout(
    supabase.from(table).update(patchToSend).eq(filterCol, filterVal),
    10000,
    label
  );

  if (error) {
    if (isTableNotFoundError(error)) return false;
    throw new Error(formatPostgrestError(table, error));
  }
  return true;
}

export async function unblockUserWithResetRating(
  userId: string
): Promise<void> {
  const ref = userRefMap.get(userId);
  const idCol = ref?.idColumn || 'id';
  const idVal = ref?.idValue || userId;
  const rawRow = ref?.rawRow || {};

  await applySafeRowUpdate(
    USERS_TABLE,
    idCol,
    idVal,
    rawRow,
    [
      {
        candidates: ['bloqueado', 'is_blocked', 'blocked', 'suspendido', 'is_suspended'],
        value: false,
      },
      {
        candidates: [
          'calificacion',
          'calificacion_promedio',
          'promedio_calificacion',
          'rating',
          'rating_avg',
          'puntuacion',
          'estrellas',
          'score',
        ],
        value: 2.0,
      },
    ],
    { bloqueado: false, calificacion: 2.0 },
    `Desbloqueo de usuario en ${USERS_TABLE}`
  );

  if (ref?.rawRow) {
    const patch = pickExistingColumnPatch(ref.rawRow, [
      {
        candidates: ['bloqueado', 'is_blocked', 'blocked', 'suspendido', 'is_suspended'],
        value: false,
      },
      {
        candidates: [
          'calificacion',
          'calificacion_promedio',
          'promedio_calificacion',
          'rating',
          'rating_avg',
          'puntuacion',
          'estrellas',
          'score',
        ],
        value: 2.0,
      },
    ]);
    Object.assign(ref.rawRow, patch);
  }
}

export async function approveDriverAccount(driverId: string): Promise<void> {
  const ref = userRefMap.get(driverId);
  const idCol = ref?.idColumn || 'id';
  const idVal = ref?.idValue || driverId;
  const rawRow = ref?.rawRow || {};

  const statusGroups: Array<{ candidates: string[]; value: unknown }> = [
    {
      candidates: [
        'estado_verificacion',
        'verification_status',
        'estado_aprobacion',
        'approval_status',
        'estado_documentos',
        'document_status',
        'estado_docs',
        'estado',
        'status',
      ],
      value: 'aprobado',
    },
    {
      candidates: ['verificado', 'verified', 'aprobado', 'is_approved', 'documentos_aprobados'],
      value: true,
    },
    {
      candidates: ['motivo_rechazo', 'rejection_reason', 'razon_rechazo'],
      value: null,
    },
  ];

  // If usuarios has none of the status columns, don't fail unnecessarily
  const userPatch = pickExistingColumnPatch(rawRow, statusGroups);
  if (Object.keys(userPatch).length > 0 || !vehicleDocRefMap.has(driverId)) {
    await applySafeRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      rawRow,
      statusGroups,
      { estado_verificacion: 'aprobado', motivo_rechazo: null },
      `Aprobación en ${USERS_TABLE}`
    );
  }

  const docRefs = vehicleDocRefMap.get(driverId) || [];
  for (const docRef of docRefs) {
    await applySafeRowUpdate(
      VEHICLE_DOCS_TABLE,
      docRef.filterColumn,
      docRef.filterValue,
      docRef.rawRow,
      statusGroups,
      { estado_verificacion: 'aprobado', motivo_rechazo: null },
      `Aprobación en ${VEHICLE_DOCS_TABLE}`
    );
  }
}

export async function rejectDriverAccount(
  driverId: string,
  reason: string
): Promise<void> {
  const cleanReason = reason.trim();
  const ref = userRefMap.get(driverId);
  const idCol = ref?.idColumn || 'id';
  const idVal = ref?.idValue || driverId;
  const rawRow = ref?.rawRow || {};

  const statusGroups: Array<{ candidates: string[]; value: unknown }> = [
    {
      candidates: [
        'estado_verificacion',
        'verification_status',
        'estado_aprobacion',
        'approval_status',
        'estado_documentos',
        'document_status',
        'estado_docs',
        'estado',
        'status',
      ],
      value: 'rechazado',
    },
    {
      candidates: ['verificado', 'verified', 'aprobado', 'is_approved', 'documentos_aprobados'],
      value: false,
    },
    {
      candidates: [
        'motivo_rechazo',
        'rejection_reason',
        'razon_rechazo',
        'observaciones',
      ],
      value: cleanReason,
    },
  ];

  const userPatch = pickExistingColumnPatch(rawRow, statusGroups);
  if (Object.keys(userPatch).length > 0 || !vehicleDocRefMap.has(driverId)) {
    await applySafeRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      rawRow,
      statusGroups,
      { estado_verificacion: 'rechazado', motivo_rechazo: cleanReason },
      `Rechazo en ${USERS_TABLE}`
    );
  }

  const docRefs = vehicleDocRefMap.get(driverId) || [];
  for (const docRef of docRefs) {
    await applySafeRowUpdate(
      VEHICLE_DOCS_TABLE,
      docRef.filterColumn,
      docRef.filterValue,
      docRef.rawRow,
      statusGroups,
      { estado_verificacion: 'rechazado', motivo_rechazo: cleanReason },
      `Rechazo en ${VEHICLE_DOCS_TABLE}`
    );
  }
}

export async function updateTeamMemberRole(
  userId: string,
  newRole: UserRole
): Promise<void> {
  const ref = userRefMap.get(userId);
  const idCol = ref?.idColumn || 'id';
  const idVal = ref?.idValue || userId;
  const rawRow = ref?.rawRow || {};

  await applySafeRowUpdate(
    USERS_TABLE,
    idCol,
    idVal,
    rawRow,
    [
      {
        candidates: ['rol', 'role', 'tipo', 'tipo_usuario', 'user_type', 'cargo', 'perfil'],
        value: newRole,
      },
    ],
    { rol: newRole },
    `Actualización de rol en ${USERS_TABLE}`
  );
}

/**
 * Updates user data, vehicle info, verification status, and photo/document URLs
 * across existing columns of usuarios and vehiculos_documentos.
 */
export async function saveUserAndDocsChanges(
  user: MoxiUser,
  payload: UserDetailsUpdatePayload
): Promise<{ updatedUser: MoxiUser; updatedTables: string[] }> {
  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const docRefs = vehicleDocRefMap.get(user.id) || [];
  const updatedTables: string[] = [];

  const userFieldGroups: Array<{ candidates: string[]; value: unknown }> = [
    {
      candidates: ['nombre_completo', 'nombre', 'full_name', 'display_name', 'name', 'username'],
      value: payload.nombre.trim(),
    },
    {
      candidates: ['email', 'correo', 'correo_electronico', 'user_email', 'mail'],
      value: payload.email.trim(),
    },
    {
      candidates: ['telefono', 'phone', 'celular', 'movil', 'whatsapp', 'phone_number', 'tel'],
      value: payload.telefono.trim(),
    },
    {
      candidates: ['rol', 'role', 'tipo', 'tipo_usuario', 'user_type', 'cargo', 'perfil'],
      value: payload.rol,
    },
    {
      candidates: [
        'calificacion',
        'calificacion_promedio',
        'promedio_calificacion',
        'rating',
        'rating_avg',
        'puntuacion',
        'estrellas',
        'score',
      ],
      value: payload.calificacion,
    },
    {
      candidates: ['bloqueado', 'is_blocked', 'blocked', 'suspendido', 'is_suspended'],
      value: payload.bloqueado,
    },
    {
      candidates: [
        'estado_verificacion',
        'verification_status',
        'estado_aprobacion',
        'approval_status',
        'estado_documentos',
        'document_status',
        'estado_docs',
        'estado',
        'status',
      ],
      value: payload.estado_verificacion,
    },
    {
      candidates: ['verificado', 'verified', 'aprobado', 'is_approved', 'documentos_aprobados'],
      value: payload.estado_verificacion === 'aprobado',
    },
    {
      candidates: ['motivo_rechazo', 'rejection_reason', 'razon_rechazo', 'observaciones'],
      value: payload.motivo_rechazo,
    },
    {
      candidates: ['vehiculo_marca', 'marca_vehiculo', 'vehicle_make', 'marca', 'brand'],
      value: payload.vehiculo_marca.trim(),
    },
    {
      candidates: ['vehiculo_modelo', 'modelo_vehiculo', 'vehicle_model', 'modelo', 'model', 'linea'],
      value: payload.vehiculo_modelo.trim(),
    },
    {
      candidates: ['vehiculo_placa', 'placa', 'license_plate', 'plate', 'matricula'],
      value: payload.vehiculo_placa.trim(),
    },
    {
      candidates: ['vehiculo_color', 'color_vehiculo', 'vehicle_color', 'color'],
      value: payload.vehiculo_color.trim(),
    },
    {
      candidates: ['tipo_vehiculo', 'vehiculo_tipo', 'vehicle_type', 'categoria_vehiculo'],
      value: payload.vehiculo_tipo.trim(),
    },
    {
      candidates: ['vehiculo_anio', 'anio', 'ano', 'year'],
      value: payload.vehiculo_anio.trim(),
    },
    {
      candidates: ['avatar_url', 'foto_perfil', 'foto_perfil_url', 'profile_photo_url', 'photo_url', 'foto', 'avatar'],
      value: payload.avatar_url,
    },
    {
      candidates: ['selfie_url', 'foto_selfie', 'selfie', 'verificacion_facial_url', 'foto_rostro'],
      value: payload.selfie_url,
    },
    {
      candidates: ['licencia_url', 'licencia_frente_url', 'foto_licencia', 'foto_licencia_frente', 'license_url', 'license_front_url', 'licencia'],
      value: payload.licencia_url,
    },
    {
      candidates: ['licencia_reverso_url', 'licencia_respaldo_url', 'foto_licencia_reverso', 'foto_licencia_respaldo', 'license_back_url'],
      value: payload.licencia_reverso_url,
    },
    {
      candidates: ['soat_url', 'foto_soat', 'soat_photo_url', 'seguro_url', 'poliza_url', 'soat'],
      value: payload.soat_url,
    },
    {
      candidates: ['tarjeta_propiedad_url', 'foto_tarjeta_propiedad', 'matricula_url', 'foto_matricula', 'ownership_card_url', 'tarjeta_propiedad'],
      value: payload.tarjeta_propiedad_url,
    },
    {
      candidates: ['vehiculo_url', 'foto_vehiculo', 'foto_moto', 'foto_placa', 'vehicle_photo_url', 'foto_carro', 'vehiculo'],
      value: payload.vehiculo_url,
    },
    {
      candidates: ['cedula_url', 'foto_cedula', 'documento_url', 'foto_documento', 'dni_url', 'identidad_url'],
      value: payload.cedula_url,
    },
  ];

  const userPatch = pickExistingColumnPatch(rawUsuario, userFieldGroups);
  if (Object.keys(userPatch).length > 0) {
    const ok = await applySafeRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      rawUsuario,
      userFieldGroups,
      userPatch,
      `Actualización de datos en ${USERS_TABLE}`
    );
    if (ok) {
      updatedTables.push(USERS_TABLE);
      if (ref?.rawRow) Object.assign(ref.rawRow, userPatch);
    }
  }

  for (const docRef of docRefs) {
    const docPatch = pickExistingColumnPatch(docRef.rawRow, userFieldGroups);
    if (Object.keys(docPatch).length > 0) {
      const ok = await applySafeRowUpdate(
        VEHICLE_DOCS_TABLE,
        docRef.filterColumn,
        docRef.filterValue,
        docRef.rawRow,
        userFieldGroups,
        docPatch,
        `Actualización de documentos en ${VEHICLE_DOCS_TABLE}`
      );
      if (ok) {
        if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
          updatedTables.push(VEHICLE_DOCS_TABLE);
        }
        Object.assign(docRef.rawRow, docPatch);
      }
    }
  }

  // Build fresh gallery reflecting updated URLs
  const updatedRawUsuario = { ...rawUsuario, ...userPatch };
  const rebuiltGallery: UserDocumentPhoto[] = [];
  const pushManual = (
    url: string | null,
    category: DocumentPhotoCategory,
    fieldKey: string,
    label: string,
    subtitle: string,
    sourceTable: string
  ) => {
    if (!url || !url.trim()) return;
    rebuiltGallery.push({
      id: `${sourceTable}:${fieldKey}`,
      fieldKey,
      sourceTable,
      category,
      label,
      subtitle,
      url: url.trim(),
    });
  };

  pushManual(
    payload.avatar_url,
    'perfil',
    'foto_perfil',
    'Foto de perfil',
    'Imagen principal de la cuenta',
    USERS_TABLE
  );
  pushManual(
    payload.selfie_url,
    'perfil',
    'selfie_url',
    'Selfie de verificación',
    'Identidad facial registrada',
    USERS_TABLE
  );
  pushManual(
    payload.vehiculo_url,
    'vehiculo',
    'foto_vehiculo',
    'Foto del vehículo / moto',
    'Vista del vehículo y placa',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.licencia_url,
    'licencia',
    'licencia_frente',
    'Licencia de conducción (Frente)',
    'Frente, categoría y vigencia',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.licencia_reverso_url,
    'licencia',
    'licencia_reverso',
    'Licencia de conducción (Respaldo)',
    'Restricciones y categoría al respaldo',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.tarjeta_propiedad_url,
    'tarjeta_propiedad',
    'tarjeta_propiedad',
    'Tarjeta de propiedad / Matrícula',
    'Datos del vehículo y propietario',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.soat_url,
    'soat',
    'soat_url',
    'Póliza SOAT / Seguro',
    'Vigencia y número de póliza',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.cedula_url,
    'identidad',
    'cedula_url',
    'Cédula / Documento de identidad',
    'Documento oficial del usuario',
    USERS_TABLE
  );

  // Preserve any extra auto-detected images that weren't explicitly cleared
  const updatedUser: MoxiUser = {
    ...user,
    nombre: payload.nombre.trim() || user.nombre,
    email: payload.email.trim(),
    telefono: payload.telefono.trim() || 'No registrado',
    rol: payload.rol,
    calificacion: payload.calificacion,
    bloqueado: payload.bloqueado,
    estado_verificacion: payload.estado_verificacion,
    motivo_rechazo: payload.motivo_rechazo,
    vehiculo_marca: payload.vehiculo_marca.trim(),
    vehiculo_modelo: payload.vehiculo_modelo.trim(),
    vehiculo_placa: payload.vehiculo_placa.trim() || 'Sin placa',
    vehiculo_color: payload.vehiculo_color.trim(),
    vehiculo_tipo: payload.vehiculo_tipo.trim(),
    vehiculo_anio: payload.vehiculo_anio.trim(),
    avatar_url: payload.avatar_url,
    selfie_url: payload.selfie_url,
    licencia_url: payload.licencia_url,
    licencia_reverso_url: payload.licencia_reverso_url,
    soat_url: payload.soat_url,
    tarjeta_propiedad_url: payload.tarjeta_propiedad_url,
    vehiculo_url: payload.vehiculo_url,
    cedula_url: payload.cedula_url,
    documentos_galeria: deduplicateGalleryPhotos([
      ...rebuiltGallery,
      ...user.documentos_galeria.filter((d) => d.category === 'otro'),
    ]),
    raw_usuario: updatedRawUsuario,
    raw_vehiculo_doc: docRefs[0]?.rawRow ?? user.raw_vehiculo_doc,
  };

  return { updatedUser, updatedTables };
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
    supabase.from(NOTIFICATIONS_TABLE).select('*').limit(100),
    10000,
    `Carga de tabla ${NOTIFICATIONS_TABLE}`
  );

  if (error) {
    if (isTableNotFoundError(error)) {
      return { notifications: [], missingTable: true };
    }
    throw new Error(formatPostgrestError(NOTIFICATIONS_TABLE, error));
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

  const { data, error } = await withTimeout(
    supabase
      .from(NOTIFICATIONS_TABLE)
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
    `Envío de comunicado en ${NOTIFICATIONS_TABLE}`
  );

  if (error) {
    throw new Error(formatPostgrestError(NOTIFICATIONS_TABLE, error));
  }

  return normalizeNotification(data as RawRow);
}

export const supabaseService = {
  fetchUserProfileByAuth,
  fetchAllUsers,
  fetchAllTrips,
  fetchOpenSupportTicketsCount,
  unblockUserWithResetRating,
  approveDriverAccount,
  rejectDriverAccount,
  updateTeamMemberRole,
  saveUserAndDocsChanges,
  sendTeamPasswordResetEmail,
  fetchNotifications,
  sendMoxiNotification,
};
