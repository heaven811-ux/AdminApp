import { getSupabaseClient, withTimeout } from './supabase';
import type {
  DocumentPhotoCategory,
  DocumentPhotoStatus,
  DriverVehicleRecord,
  KycDocumentSlotKey,
  ModalityKey,
  MoxiNotification,
  MoxiTrip,
  MoxiUser,
  UserDetailsUpdatePayload,
  UserDocumentPhoto,
  UserRole,
  VehicleCategory,
  VerificationStatus,
} from '../types/moxi';

type RawRow = Record<string, unknown>;

export const PRIMARY_ADMIN_EMAIL = 'heaven811@gmail.com';
export const USERS_TABLE = 'usuarios';
export const VEHICLE_DOCS_TABLE = 'vehiculos_documentos';
export const TRIPS_TABLE = 'viajes';
export const NOTIFICATIONS_TABLE = 'notificaciones';
export const KYC_STORAGE_BUCKET = 'kyc-documentos';

interface SignedUrlCacheEntry {
  url: string;
  source: 'direct' | 'signed' | 'public' | 'failed';
  storagePath: string | null;
  expiresAt: number;
}

const SIGNED_URL_TTL_MS = 50 * 60 * 1000;
const MISSING_FILE_CACHE_TTL_MS = 60 * 1000;
const STORAGE_LIST_CACHE_TTL_MS = 5 * 60 * 1000;

interface StorageListItem {
  name: string;
  id?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

type ResolveKycUrlResult = {
  url: string;
  source: 'direct' | 'signed' | 'public' | 'failed';
  storagePath: string | null;
};

const signedUrlCache = new Map<string, SignedUrlCacheEntry>();
const missingStoragePathCache = new Map<string, number>();
const inFlightResolveUrlMap = new Map<string, Promise<ResolveKycUrlResult>>();
const inFlightCreateSignedMap = new Map<string, Promise<string | null>>();

const storageListCache = new Map<
  string,
  { ok: boolean; items: StorageListItem[]; expiresAt: number }
>();
const inFlightStorageListMap = new Map<
  string,
  Promise<{ ok: boolean; items: StorageListItem[] }>
>();

const userStorageKycCache = new Map<
  string,
  {
    data: Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>;
    expiresAt: number;
  }
>();
const inFlightUserStorageKycMap = new Map<
  string,
  Promise<Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>>
>();

const vehicleCategoryStorageCache = new Map<
  string,
  {
    data: Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>;
    expiresAt: number;
  }
>();
const inFlightVehicleCategoryStorageMap = new Map<
  string,
  Promise<Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>>
>();

const unassignedRootFilesCache = new Map<
  string,
  { data: ResolvedCanonicalKycFile[]; expiresAt: number }
>();
const inFlightUnassignedRootFilesMap = new Map<
  string,
  Promise<ResolvedCanonicalKycFile[]>
>();

const allUserStorageFilesCache = new Map<
  string,
  { data: ExtraStorageFile[]; expiresAt: number }
>();
const inFlightAllUserStorageFilesMap = new Map<
  string,
  Promise<ExtraStorageFile[]>
>();

function invalidateUserStorageCaches(userId: string): void {
  const cleanId = (userId || '').trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!cleanId) return;

  for (const key of Array.from(storageListCache.keys())) {
    if (key.toLowerCase() === cleanId || key.toLowerCase().startsWith(`${cleanId}/`)) {
      storageListCache.delete(key);
    }
  }
  for (const key of Array.from(userStorageKycCache.keys())) {
    if (key.toLowerCase().startsWith(`${cleanId}:`)) {
      userStorageKycCache.delete(key);
    }
  }
  for (const key of Array.from(vehicleCategoryStorageCache.keys())) {
    if (key.toLowerCase().startsWith(`${cleanId}:`)) {
      vehicleCategoryStorageCache.delete(key);
    }
  }
  unassignedRootFilesCache.delete(cleanId);
  allUserStorageFilesCache.delete(cleanId);
}

async function listStorageFolderCached(
  folder: string,
  options?: { forceRefresh?: boolean }
): Promise<{ ok: boolean; items: StorageListItem[] }> {
  const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, '');
  if (!cleanFolder) return { ok: false, items: [] };

  if (!options?.forceRefresh) {
    const cached = storageListCache.get(cleanFolder);
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: cached.ok, items: cached.items };
    }
    const inFlight = inFlightStorageListMap.get(cleanFolder);
    if (inFlight) return inFlight;
  }

  const supabase = getSupabaseClient();
  const task = (async (): Promise<{ ok: boolean; items: StorageListItem[] }> => {
    try {
      const { data, error } = await withTimeout(
        supabase.storage
          .from(KYC_STORAGE_BUCKET)
          .list(cleanFolder, { limit: 100 }),
        8000,
        `Listado de ${KYC_STORAGE_BUCKET}/${cleanFolder}`
      );
      if (error || !Array.isArray(data)) {
        return { ok: false, items: [] };
      }
      const items: StorageListItem[] = data.map((item) => ({
        name: item.name,
        id: item.id,
        updated_at: item.updated_at,
        created_at: item.created_at,
      }));
      storageListCache.set(cleanFolder, {
        ok: true,
        items,
        expiresAt: Date.now() + STORAGE_LIST_CACHE_TTL_MS,
      });
      return { ok: true, items };
    } catch {
      return { ok: false, items: [] };
    } finally {
      inFlightStorageListMap.delete(cleanFolder);
    }
  })();

  if (!options?.forceRefresh) {
    inFlightStorageListMap.set(cleanFolder, task);
  }
  return task;
}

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
  rowId: string;
  filterColumn: string;
  filterValue: string;
  rawRow: RawRow;
}

const userRefMap = new Map<string, UserMutationRef>();
const vehicleDocRefMap = new Map<string, VehicleDocMutationRef[]>();

export function formatVehicleCategoryLabel(category: VehicleCategory): string {
  if (category === 'moto') return 'Moto';
  if (category === 'taxi') return 'Taxi';
  return 'Carro';
}

export function detectVehicleCategoryFromPath(
  pathOrUrl: string | null | undefined
): VehicleCategory | null {
  const s = (pathOrUrl || '').toLowerCase();
  if (!s) return null;
  if (/(?:^|\/|_|-)(taxi)(?:\/|_|-|\.|$)/i.test(s)) return 'taxi';
  if (/(?:^|\/|_|-)(moto|motocicleta|motorcycle|scooter|bike)(?:\/|_|-|\.|$)/i.test(s)) {
    return 'moto';
  }
  if (/(?:^|\/|_|-)(carro|auto|automovil|car|sedan|suv|camioneta)(?:\/|_|-|\.|$)/i.test(s)) {
    return 'carro';
  }
  return null;
}

export function detectVehicleCategoryFromRow(
  row: RawRow,
  plate?: string,
  paths: Array<string | null | undefined> = []
): VehicleCategory {
  const explicitValues = [
    row.tipo_vehiculo,
    row.vehiculo_tipo,
    row.categoria,
    row.categoria_vehiculo,
    row.vehicle_type,
    row.vehicle_category,
    row.clase,
    row.clase_vehiculo,
    row.tipo,
    row.servicio,
    row.tipo_servicio,
    row.modalidad,
  ]
    .map((v) => asString(v, '').toLowerCase().trim())
    .filter(Boolean);

  for (const val of explicitValues) {
    if (/\btaxi\b|servicio\s*p[uú]blico|amarillo/.test(val) && !/mototaxi|moto\s*taxi/.test(val)) {
      return 'taxi';
    }
  }
  for (const val of explicitValues) {
    if (/(moto|motocicleta|motorcycle|scooter|ciclo|bike|mototaxi)/.test(val)) {
      return 'moto';
    }
  }
  for (const val of explicitValues) {
    if (/(carro|auto|autom[oó]vil|sed[aá]n|suv|camioneta|hatchback|pickup|van|\bcar\b|particular)/.test(val)) {
      return 'carro';
    }
  }

  for (const p of paths) {
    const fromPath = detectVehicleCategoryFromPath(p);
    if (fromPath) return fromPath;
  }

  // Fallback: standard Colombian license plate format
  const cleanPlate = (plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^[A-Z]{3}\d{2}[A-Z]$/.test(cleanPlate)) {
    return 'moto';
  }
  if (/^[A-Z]{3}\d{3}$/.test(cleanPlate)) {
    const color = asString(row.vehiculo_color ?? row.color_vehiculo ?? row.color, '').toLowerCase();
    if (color.includes('amarill') || color.includes('yellow')) {
      return 'taxi';
    }
    return 'carro';
  }

  return 'carro';
}

function getVehicleRowUniqueId(row: RawRow, index: number): string {
  const rawId = asNullableString(row.id ?? row.vehiculo_id ?? row.doc_id ?? row.uuid);
  if (rawId) return rawId;
  const plate = extractPlateText(row);
  if (plate) return `plate_${plate}_${index}`;
  return `vehiculo_row_${index}`;
}

export function isPrimaryAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;
}

/**
 * Identifies the shielded Primary Administrator (SUPER_ADMIN) account.
 * Protection must ONLY prevent deletion, blocking by others, or removing the
 * admin role — operational driver status changes MUST remain allowed.
 */
export function isProtectedSuperAdminAccount(
  user?: { email?: string | null; raw_usuario?: RawRow | null } | string | null
): boolean {
  if (!user) return false;
  if (typeof user === 'string') return isPrimaryAdminEmail(user);
  if (isPrimaryAdminEmail(user.email)) return true;
  const rawRole = String(
    user.raw_usuario?.rol ??
      user.raw_usuario?.role ??
      user.raw_usuario?.tipo_usuario ??
      ''
  )
    .toLowerCase()
    .trim();
  return rawRole === 'super_admin' || rawRole === 'superadmin';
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
        row.plate ??
        row.placa ??
        row.license_plate ??
        row.vehiculo_marca ??
        row.moto_brand ??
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
    row.account_status ??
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
    raw === 'pendiente_con_permiso' ||
    raw === 'pendiente con permiso' ||
    raw === 'con_permiso' ||
    raw === 'pending_allowed' ||
    raw === 'pending_with_permission' ||
    raw === 'habilitado_provisional'
  ) {
    return 'pendiente_con_permiso';
  }
  if (
    raw === 'pendiente_sin_permiso' ||
    raw === 'pendiente sin permiso' ||
    raw === 'sin_permiso' ||
    raw === 'pending_blocked' ||
    raw === 'pending_without_permission' ||
    raw === 'bloqueado_documentos'
  ) {
    return 'pendiente_sin_permiso';
  }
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
  if (raw === 'pendiente' || raw === 'pending') {
    const canWorkExplicit =
      row.permiso_trabajar ??
      row.puede_operar ??
      row.habilitado_operar ??
      row.con_permiso;
    if (canWorkExplicit !== undefined && canWorkExplicit !== null) {
      return isTruthyFlag(canWorkExplicit)
        ? 'pendiente_con_permiso'
        : 'pendiente_sin_permiso';
    }
    return 'pendiente';
  }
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
  /(foto|photo|url|img|imagen|image|avatar|selfie|rostro|face|licencia|license|pase|brevete|soat|seguro|poliza|tarjeta|propiedad|matricula|runt|cedula|dni|identidad|doc|documento|vehiculo|vehicle|moto|carro|placa|plate|frente|anverso|reverso|respaldo|back|front|tecnomecanica|kyc|archivo|file|path|ruta)/i;

const NON_IMAGE_FIELD_RE =
  /(estado|status|motivo|razon|reason|observacion|nota|numero|number|num_|fecha|date|vence|vencimiento|vigencia|expir|categoria|category|tipo_doc|tipo_vehiculo|vehiculo_tipo|marca|modelo|color|anio|ano|year|email|correo|telefono|phone|celular|nombre|name|id$|_id$|uid|uuid|rol|role|aprobado|aprobada|verificado|verificada|rechazado|rechazada|bloqueado|disponible|activo|online|lat|lng|lon|precio|tarifa|calificacion|rating|score|estrellas|created_at|updated_at)/i;

const NON_IMAGE_VALUE_RE =
  /^(pendiente|aprobado|aprobada|approved|rechazado|rechazada|rejected|negado|negada|en_revision|revision|verified|verificado|verificada|true|false|si|sí|no|null|undefined|n\/a|-|sin placa|moto|carro|auto|camioneta|taxi|a1|a2|b1|b2|b3|c1|c2|c3)$/i;

const IMAGE_EXTENSION_RE =
  /\.(jpg|jpeg|png|webp|gif|bmp|avif|heic|svg|jfif|pdf)(\?.*)?$/i;

export function extractKycStoragePath(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (!trimmed || /^data:image\//i.test(trimmed)) return null;

  // Match Supabase Storage URLs pointing to kyc-documentos (public, authenticated, or sign)
  const bucketUrlMatch = trimmed.match(
    /\/storage\/v1\/object\/(?:public|authenticated|sign)\/kyc-documentos\/([^?#]+)/i
  );
  if (bucketUrlMatch?.[1]) {
    try {
      return decodeURIComponent(bucketUrlMatch[1]).replace(/^\/+/, '');
    } catch {
      return bucketUrlMatch[1].replace(/^\/+/, '');
    }
  }

  // Match relative URL containing kyc-documentos/
  if (new RegExp(`^/?${KYC_STORAGE_BUCKET}/`, 'i').test(trimmed)) {
    return trimmed
      .replace(/^\/+/, '')
      .replace(new RegExp(`^${KYC_STORAGE_BUCKET}/`, 'i'), '')
      .split('?')[0]
      .replace(/^\/+/, '');
  }

  // Any external http(s) URL that is not pointing to kyc-documentos
  if (/^https?:\/\//i.test(trimmed)) return null;

  // Relative storage path inside kyc-documentos (e.g. "userId/selfie.jpg" or "selfie_123.jpg")
  const clean = trimmed.replace(/^\/+/, '').split('?')[0];
  if (
    clean &&
    !NON_IMAGE_VALUE_RE.test(clean) &&
    !/\s{2,}/.test(clean) &&
    (clean.includes('/') || IMAGE_EXTENSION_RE.test(clean))
  ) {
    return clean;
  }

  return null;
}

export async function resolveKycPhotoUrl(
  rawValue: string,
  options?: { forceSign?: boolean }
): Promise<{
  url: string;
  source: 'direct' | 'signed' | 'public' | 'failed';
  storagePath: string | null;
}> {
  const trimmed = (rawValue || '').trim();
  if (!trimmed) {
    return { url: '', source: 'failed', storagePath: null };
  }

  if (/^data:image\//i.test(trimmed)) {
    return { url: trimmed, source: 'direct', storagePath: null };
  }

  const storagePath = extractKycStoragePath(trimmed);

  // External HTTP URLs not in kyc-documentos load directly unless forceSign finds a path
  if (!storagePath && /^https?:\/\//i.test(trimmed)) {
    return { url: trimmed, source: 'direct', storagePath: null };
  }

  if (!storagePath) {
    return { url: trimmed, source: 'direct', storagePath: null };
  }

  const cacheKey = `${KYC_STORAGE_BUCKET}:${storagePath}`;
  if (!options?.forceSign) {
    const cached = signedUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        url: cached.url,
        source: cached.source,
        storagePath: cached.storagePath,
      };
    }
    const inFlight = inFlightResolveUrlMap.get(cacheKey);
    if (inFlight) return inFlight;
  }

  const supabase = getSupabaseClient();
  const task = (async (): Promise<ResolveKycUrlResult> => {
    try {
      const { data, error } = await withTimeout(
        supabase.storage
          .from(KYC_STORAGE_BUCKET)
          .createSignedUrl(storagePath, 3600),
        8000,
        `Firma temporal de ${storagePath}`
      );

      if (!error && data?.signedUrl) {
        const entry: SignedUrlCacheEntry = {
          url: data.signedUrl,
          source: 'signed',
          storagePath,
          expiresAt: Date.now() + SIGNED_URL_TTL_MS,
        };
        signedUrlCache.set(cacheKey, entry);
        return { url: entry.url, source: entry.source, storagePath };
      }
    } catch (err) {
      console.warn(`[Moxi Storage] createSignedUrl falló para "${storagePath}":`, err);
    }

    // Fallback to getPublicUrl
    try {
      const { data: publicData } = supabase.storage
        .from(KYC_STORAGE_BUCKET)
        .getPublicUrl(storagePath);

      if (publicData?.publicUrl) {
        const entry: SignedUrlCacheEntry = {
          url: publicData.publicUrl,
          source: 'public',
          storagePath,
          expiresAt: Date.now() + SIGNED_URL_TTL_MS,
        };
        signedUrlCache.set(cacheKey, entry);
        return { url: entry.url, source: entry.source, storagePath };
      }
    } catch (err) {
      console.warn(`[Moxi Storage] getPublicUrl falló para "${storagePath}":`, err);
    }

    if (/^https?:\/\//i.test(trimmed)) {
      return { url: trimmed, source: 'direct', storagePath };
    }

    const baseUrl = getSupabasePublicBase();
    const manualFallback = baseUrl
      ? `${baseUrl}/storage/v1/object/public/${KYC_STORAGE_BUCKET}/${storagePath}`
      : '';
    return {
      url: manualFallback,
      source: manualFallback ? 'public' : 'failed',
      storagePath,
    };
  })().finally(() => {
    inFlightResolveUrlMap.delete(cacheKey);
  });

  if (!options?.forceSign) {
    inFlightResolveUrlMap.set(cacheKey, task);
  }
  return task;
}

const DATE_ONLY_VALUE_RE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T\s].*)?$/;
const EMAIL_VALUE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function resolveCandidateImageUrl(
  rawValue: string,
  fieldKey: string,
  sourceTable: string = USERS_TABLE
): { url: string; rawPath: string } | null {
  const trimmed = rawValue.trim();
  if (!trimmed || NON_IMAGE_VALUE_RE.test(trimmed)) {
    return null;
  }

  if (/^data:image\//i.test(trimmed)) {
    return { url: trimmed, rawPath: trimmed };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return { url: trimmed, rawPath: trimmed };
  }

  if (/supabase\.co\/storage\//i.test(trimmed)) {
    const normalized = trimmed.startsWith('//')
      ? `https:${trimmed}`
      : `https://${trimmed.replace(/^\/+/, '')}`;
    return { url: normalized, rawPath: trimmed };
  }

  const baseUrl = getSupabasePublicBase();
  if (trimmed.startsWith('/storage/v1/')) {
    return {
      url: baseUrl ? `${baseUrl}${trimmed}` : trimmed,
      rawPath: trimmed,
    };
  }

  // Skip obvious non-image strings (emails, ISO dates, timestamps)
  if (EMAIL_VALUE_RE.test(trimmed) || DATE_ONLY_VALUE_RE.test(trimmed)) {
    return null;
  }

  const isVehicleDocsTable = sourceTable === VEHICLE_DOCS_TABLE;
  const hasExplicitBucketPrefix = new RegExp(`^/?${KYC_STORAGE_BUCKET}/`, 'i').test(trimmed);
  const hasStorageSlashPath =
    /^[a-z0-9_.-]+(?:\/[a-z0-9_.,@%&+=()-]+)+$/i.test(trimmed) &&
    !trimmed.includes(' ') &&
    !trimmed.includes('@');
  const hasImageExtension = IMAGE_EXTENSION_RE.test(trimmed);

  // In vehiculos_documentos, accept any column name whose value is a Storage path or image file
  if (isVehicleDocsTable) {
    if (
      hasExplicitBucketPrefix ||
      hasImageExtension ||
      trimmed.includes('/storage/') ||
      hasStorageSlashPath
    ) {
      const cleanPath =
        extractKycStoragePath(trimmed) || trimmed.replace(/^\/+/, '');
      const cacheKey = `${KYC_STORAGE_BUCKET}:${cleanPath}`;
      const cached = signedUrlCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() && cached.url) {
        return { url: cached.url, rawPath: trimmed };
      }

      const publicPreview = baseUrl
        ? `${baseUrl}/storage/v1/object/public/${KYC_STORAGE_BUCKET}/${cleanPath}`
        : trimmed;
      return { url: publicPreview, rawPath: trimmed };
    }
    return null;
  }

  // For usuarios, skip metadata columns unless value has an explicit image extension or bucket prefix
  if (
    NON_IMAGE_FIELD_RE.test(fieldKey) &&
    !hasImageExtension &&
    !hasExplicitBucketPrefix
  ) {
    return null;
  }

  const looksLikeKycPath =
    hasExplicitBucketPrefix ||
    (IMAGE_FIELD_HINT_RE.test(fieldKey) &&
      (hasImageExtension ||
        trimmed.includes('/storage/') ||
        hasStorageSlashPath));

  if (looksLikeKycPath) {
    const cleanPath =
      extractKycStoragePath(trimmed) || trimmed.replace(/^\/+/, '');
    const cacheKey = `${KYC_STORAGE_BUCKET}:${cleanPath}`;
    const cached = signedUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && cached.url) {
      return { url: cached.url, rawPath: trimmed };
    }

    const publicPreview = baseUrl
      ? `${baseUrl}/storage/v1/object/public/${KYC_STORAGE_BUCKET}/${cleanPath}`
      : trimmed;
    return { url: publicPreview, rawPath: trimmed };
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

export function canonicalizePhotoIdentity(rawOrUrl: string): string {
  const trimmed = (rawOrUrl || '').trim();
  if (!trimmed) return '';
  if (/^data:image\//i.test(trimmed)) return trimmed;

  const storagePath = extractKycStoragePath(trimmed);
  if (storagePath) {
    return `kyc:${storagePath.toLowerCase().replace(/^\/+/, '').replace(/\/+/g, '/')}`;
  }

  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const parsed = new URL(trimmed);
      const isSupabaseStorage = /supabase\.co\/storage\//i.test(trimmed);
      const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
      // Strip ephemeral tokens on Supabase Storage URLs so signed & public URLs match
      return isSupabaseStorage
        ? `url:${parsed.hostname.toLowerCase()}${cleanPath}`
        : `url:${parsed.hostname.toLowerCase()}${cleanPath}${parsed.search}`;
    }
  } catch {
    // Fall through to raw normalization
  }

  return trimmed.split('?')[0].toLowerCase().replace(/^\/+/, '').replace(/\/+/g, '/');
}

function classifyDocumentField(fieldKey: string): {
  category: DocumentPhotoCategory;
  slotKey: KycDocumentSlotKey;
  label: string;
  subtitle: string;
} {
  const k = fieldKey.toLowerCase();
  const isBack = /(reverso|respaldo|back|trasera|dorso|posterior|vuelta|codigo_barras|barras)/i.test(k);
  const isFront = /(frente|frontal|front|anverso|delantera|cara)/i.test(k);

  if (/(selfie|rostro|face|biometr|verificacion_facial)/i.test(k)) {
    const hasCedula = /(cedula|dni|identidad|doc)/i.test(k);
    return {
      category: 'perfil',
      slotKey: 'selfie',
      label: hasCedula ? 'Selfie con cédula' : 'Selfie de verificación',
      subtitle: hasCedula
        ? 'Rostro sosteniendo documento de identidad'
        : 'Identidad facial registrada',
    };
  }

  if (
    /(avatar|perfil|profile|picture|foto_usuario|photo_url)/i.test(k) &&
    !/(vehiculo|vehicle|moto|carro|placa|licencia|soat|tarjeta|cedula|dni|pase)/i.test(k)
  ) {
    return {
      category: 'perfil',
      slotKey: 'avatar',
      label: 'Foto de perfil en vivo',
      subtitle: 'Imagen principal de la cuenta',
    };
  }

  // Must check Tarjeta de propiedad / Licencia de tránsito BEFORE driver's license (Pase)
  if (
    /(tarjeta|propiedad|matricula|ownership|property|runt|licencia_transito|licencia_de_transito|transito)/i.test(
      k
    )
  ) {
    const sideLabel = isBack ? ' (Respaldo)' : isFront ? ' (Frente)' : '';
    return {
      category: 'tarjeta_propiedad',
      slotKey: 'tarjeta_propiedad',
      label: `Tarjeta / Licencia de tránsito${sideLabel}`,
      subtitle: 'Datos del vehículo y propietario',
    };
  }

  if (/(licencia|license|pase|brevete|conduccion)/i.test(k)) {
    const slotKey: KycDocumentSlotKey = isBack
      ? 'licencia_reverso'
      : 'licencia_frente';
    return {
      category: 'licencia',
      slotKey,
      label: isBack
        ? 'Licencia de conducción (Respaldo)'
        : 'Licencia de conducción (Pase)',
      subtitle: isBack
        ? 'Restricciones y categoría al respaldo'
        : 'Vigencia, categoría y número del pase',
    };
  }

  if (/(soat|seguro|poliza|insurance)/i.test(k)) {
    return {
      category: 'soat',
      slotKey: 'soat',
      label: 'Póliza SOAT / Seguro',
      subtitle: 'Vigencia y número de póliza',
    };
  }

  if (
    /(cedula|dni|identidad|id_card|ine|dpi|pasaporte|documento_id|cc_|doc_frente|doc_reverso|identificacion)/i.test(
      k
    )
  ) {
    const slotKey: KycDocumentSlotKey = isBack
      ? 'cedula_reverso'
      : 'cedula_frente';
    return {
      category: 'identidad',
      slotKey,
      label: isBack ? 'Cédula (Reverso)' : 'Cédula (Frente)',
      subtitle: isBack
        ? 'Reverso y código de barras legible'
        : 'Anverso del documento de identidad',
    };
  }

  // Dedicated slot for live license plate photo (placa_url, foto_placa, placa_en_vivo_url, etc.)
  if (/(placa|plate)/i.test(k)) {
    return {
      category: 'vehiculo',
      slotKey: 'placa',
      label: 'Foto de placa en vivo',
      subtitle: 'Verificación visual de la matrícula',
    };
  }

  if (/(vehiculo|vehicle|moto|carro|auto|lateral|trasera|delantera)/i.test(k)) {
    return {
      category: 'vehiculo',
      slotKey: 'vehiculo',
      label: 'Foto del vehículo / moto',
      subtitle: 'Vista exterior del vehículo registrado',
    };
  }

  return {
    category: 'otro',
    slotKey: 'otro',
    label: formatReadableFieldName(fieldKey) || 'Documento adjunto',
    subtitle: 'Imagen detectada en expediente',
  };
}

function normalizePhotoStatus(value: unknown): DocumentPhotoStatus | null {
  if (value === true || value === 1) return 'aprobado';
  if (value === false || value === 0) return 'rechazado';
  if (typeof value === 'object' && value !== null) {
    const obj = value as RawRow;
    return normalizePhotoStatus(
      obj.estado ?? obj.status ?? obj.aprobado ?? obj.aprobada ?? obj.verified
    );
  }
  const s = asString(value, '').toLowerCase().trim();
  if (!s) return null;
  if (
    s === 'aprobado' ||
    s === 'aprobada' ||
    s === 'approved' ||
    s === 'verificado' ||
    s === 'verificada' ||
    s === 'verified' ||
    s === 'ok'
  ) {
    return 'aprobado';
  }
  if (
    s === 'rechazado' ||
    s === 'rechazada' ||
    s === 'rejected' ||
    s === 'negado' ||
    s === 'negada' ||
    s === 'denied'
  ) {
    return 'rechazado';
  }
  if (
    s === 'pendiente' ||
    s === 'pending' ||
    s === 'en_revision' ||
    s === 'revision'
  ) {
    return 'pendiente';
  }
  return null;
}

const JSON_STATUS_COLUMN_CANDIDATES = [
  'documentos_estado',
  'estados_documentos',
  'kyc_estado',
  'kyc_estados',
  'verificacion_docs',
  'revision_documentos',
  'fotos_estado',
  'docs_estado',
  'estado_fotos',
  'estado_docs_detalle',
];

function getSlotStatusAliases(
  slotKey: KycDocumentSlotKey,
  fieldKey: string
): string[] {
  const baseFromField = fieldKey
    .toLowerCase()
    .replace(/^foto_/, '')
    .replace(/_url$/, '')
    .replace(/_path$/, '');

  const slotBases: Record<KycDocumentSlotKey, string[]> = {
    selfie: ['selfie', 'foto_selfie', 'selfie_cedula', 'selfie_con_cedula', 'rostro'],
    avatar: ['avatar', 'perfil', 'foto_perfil', 'photo'],
    cedula_frente: ['cedula_frente', 'cedula_anverso', 'documento_frente', 'cedula', 'dni'],
    cedula_reverso: ['cedula_reverso', 'cedula_respaldo', 'documento_reverso'],
    licencia_frente: ['licencia_frente', 'licencia_anverso', 'licencia_conduccion', 'pase', 'licencia'],
    licencia_reverso: ['licencia_reverso', 'licencia_respaldo'],
    tarjeta_propiedad: ['tarjeta_propiedad', 'licencia_transito', 'tarjeta', 'matricula'],
    soat: ['soat', 'seguro', 'poliza'],
    placa: ['placa_en_vivo', 'foto_placa', 'placa'],
    vehiculo: ['vehiculo', 'foto_vehiculo', 'moto'],
    otro: [],
  };

  const bases = Array.from(new Set([baseFromField, ...slotBases[slotKey]].filter(Boolean)));
  const cols: string[] = [];
  for (const b of bases) {
    cols.push(
      `estado_${b}`,
      `${b}_estado`,
      `${b}_status`,
      `${b}_aprobado`,
      `${b}_aprobada`,
      `${b}_verificado`,
      `${b}_verificada`
    );
  }
  return cols;
}

function getSlotReasonAliases(
  slotKey: KycDocumentSlotKey,
  fieldKey: string
): string[] {
  const baseFromField = fieldKey
    .toLowerCase()
    .replace(/^foto_/, '')
    .replace(/_url$/, '')
    .replace(/_path$/, '');
  const bases = Array.from(new Set([baseFromField, slotKey].filter(Boolean)));
  const cols: string[] = [];
  for (const b of bases) {
    cols.push(
      `motivo_${b}`,
      `motivo_rechazo_${b}`,
      `${b}_motivo`,
      `${b}_observacion`,
      `${b}_nota`
    );
  }
  return cols;
}

function parseMaybeJsonObject(val: unknown): RawRow | null {
  if (!val) return null;
  if (typeof val === 'object' && !Array.isArray(val)) return val as RawRow;
  if (typeof val === 'string') {
    const t = val.trim();
    if (t.startsWith('{') && t.endsWith('}')) {
      try {
        const parsed = JSON.parse(t);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as RawRow;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function lookupPhotoStatusAndReason(
  photo: { fieldKey: string; slotKey: KycDocumentSlotKey },
  rows: RawRow[],
  fallbackStatus: DocumentPhotoStatus
): { estado: DocumentPhotoStatus; motivo_rechazo: string | null } {
  const statusCols = getSlotStatusAliases(photo.slotKey, photo.fieldKey);
  const reasonCols = getSlotReasonAliases(photo.slotKey, photo.fieldKey);

  let foundStatus: DocumentPhotoStatus | null = null;
  let foundReason: string | null = null;

  for (const row of rows) {
    for (const col of statusCols) {
      if (row[col] !== undefined && row[col] !== null) {
        const normalized = normalizePhotoStatus(row[col]);
        if (normalized) {
          foundStatus = normalized;
          break;
        }
      }
    }
    if (foundStatus) break;
  }

  if (!foundStatus) {
    for (const row of rows) {
      for (const jsonCol of JSON_STATUS_COLUMN_CANDIDATES) {
        const obj = parseMaybeJsonObject(row[jsonCol]);
        if (!obj) continue;
        const entry =
          obj[photo.fieldKey] ?? obj[photo.slotKey];
        if (entry !== undefined && entry !== null) {
          const normalized = normalizePhotoStatus(entry);
          if (normalized) {
            foundStatus = normalized;
            if (typeof entry === 'object' && !Array.isArray(entry)) {
              foundReason = asNullableString(
                (entry as RawRow).motivo ?? (entry as RawRow).motivo_rechazo
              );
            }
            break;
          }
        }
      }
      if (foundStatus) break;
    }
  }

  if (!foundReason) {
    for (const row of rows) {
      for (const col of reasonCols) {
        const v = asNullableString(row[col]);
        if (v) {
          foundReason = v;
          break;
        }
      }
      if (foundReason) break;
    }
  }

  return {
    estado: foundStatus ?? fallbackStatus,
    motivo_rechazo: foundReason,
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

    const resolved = resolveCandidateImageUrl(trimmed, fieldKey, sourceTable);
    if (resolved) {
      const meta = classifyDocumentField(fieldKey);
      out.push({
        id: `${sourceTable}:${fieldKey}:${out.length}`,
        fieldKey,
        sourceTable,
        category: meta.category,
        slotKey: meta.slotKey,
        label: meta.label,
        subtitle: meta.subtitle,
        url: resolved.url,
        rawPath: resolved.rawPath,
        estado: 'pendiente',
        motivo_rechazo: null,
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
    // Skip status JSON objects so we don't confuse them with photos
    if (JSON_STATUS_COLUMN_CANDIDATES.includes(fieldKey.toLowerCase())) {
      return;
    }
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

function deduplicateGalleryPhotos(
  photos: UserDocumentPhoto[]
): UserDocumentPhoto[] {
  const byIdentity = new Map<string, UserDocumentPhoto>();

  for (const photo of photos) {
    const key =
      canonicalizePhotoIdentity(photo.rawPath || photo.url) ||
      canonicalizePhotoIdentity(photo.url);
    if (!key) continue;

    const existing = byIdentity.get(key);
    if (!existing) {
      byIdentity.set(key, photo);
      continue;
    }

    // Prefer the entry with a more specific slot/source when duplicate columns share the same image
    const existingScore =
      (existing.slotKey !== 'otro' ? 2 : 0) +
      (existing.sourceTable === VEHICLE_DOCS_TABLE ? 1 : 0) +
      (existing.label.toLowerCase().includes('cédula') ? 1 : 0);
    const candidateScore =
      (photo.slotKey !== 'otro' ? 2 : 0) +
      (photo.sourceTable === VEHICLE_DOCS_TABLE ? 1 : 0) +
      (photo.label.toLowerCase().includes('cédula') ? 1 : 0);

    if (candidateScore > existingScore) {
      byIdentity.set(key, photo);
    }
  }

  return Array.from(byIdentity.values()).sort(
    (a, b) => SLOT_ORDER[a.slotKey] - SLOT_ORDER[b.slotKey]
  );
}

const LICENSE_EXPIRY_COLUMN_CANDIDATES = [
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

function normalizeDateInputValue(raw: unknown): string | null {
  if (!raw) return null;
  const s = asString(raw, '').trim();
  if (!s) return null;
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const dmyMatch = s.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (dmyMatch) return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return null;
}

function extractLicenseExpiryDate(row: RawRow): string | null {
  for (const col of LICENSE_EXPIRY_COLUMN_CANDIDATES) {
    if (row[col] !== undefined && row[col] !== null) {
      const normalized = normalizeDateInputValue(row[col]);
      if (normalized) return normalized;
    }
  }
  return extractDateByRegex(row, /(licencia|license|pase)/i);
}

const SOAT_EXPIRY_COLUMN_CANDIDATES = [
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

function extractDateByRegex(
  row: RawRow,
  topicRegex: RegExp
): string | null {
  for (const [col, val] of Object.entries(row)) {
    if (val === undefined || val === null) continue;
    const lower = col.toLowerCase();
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
    const normalized = normalizeDateInputValue(val);
    if (normalized) return normalized;
  }
  return null;
}

function extractSoatExpiryDate(row: RawRow): string | null {
  for (const col of SOAT_EXPIRY_COLUMN_CANDIDATES) {
    if (row[col] !== undefined && row[col] !== null) {
      const normalized = normalizeDateInputValue(row[col]);
      if (normalized) return normalized;
    }
  }
  return extractDateByRegex(row, /soat/i);
}

export const TECNOMECANICA_EXPIRY_COLUMN_CANDIDATES = [
  'tecnomecanica_vencimiento',
  'fecha_vencimiento_tecnomecanica',
  'vencimiento_tecnomecanica',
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
  'tecno_vencimiento',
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

export function extractTecnomecanicaExpiryDate(row: RawRow): string | null {
  for (const col of TECNOMECANICA_EXPIRY_COLUMN_CANDIDATES) {
    if (row[col] !== undefined && row[col] !== null) {
      const normalized = normalizeDateInputValue(row[col]);
      if (normalized) return normalized;
    }
  }
  return extractDateByRegex(row, /(tecno|rtm|revision_tecnico)/i);
}

const CEDULA_NUMBER_COLUMN_CANDIDATES = [
  'numero_cedula',
  'cedula',
  'documento',
  'numero_documento',
  'num_documento',
  'nro_documento',
  'documento_identidad',
  'num_cedula',
  'nro_cedula',
  'dni',
  'identificacion',
  'numero_identificacion',
  'cc',
  'num_cc',
  'doc_identidad',
  'id_number',
  'document_number',
];

function isLikelyImageValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const s = value.trim();
  if (!s) return false;
  return (
    /^https?:\/\//i.test(s) ||
    /^data:image\//i.test(s) ||
    /supabase\.co\/storage\//i.test(s) ||
    s.startsWith('/storage/') ||
    s.includes('/') ||
    IMAGE_EXTENSION_RE.test(s)
  );
}

function isLikelyDocumentNumber(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'object') return null;
  const s = asString(value, '').trim();
  if (!s || isLikelyImageValue(s)) return null;
  if (EMAIL_VALUE_RE.test(s) || DATE_ONLY_VALUE_RE.test(s)) return null;
  if (NON_IMAGE_VALUE_RE.test(s)) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length >= 4 && s.length <= 28) {
    return s;
  }
  return null;
}

function extractCedulaNumber(row: RawRow): string {
  for (const col of CEDULA_NUMBER_COLUMN_CANDIDATES) {
    if (row[col] !== undefined && row[col] !== null) {
      const parsed = isLikelyDocumentNumber(row[col]);
      if (parsed) return parsed;
    }
  }
  return '';
}

function extractPlateText(row: RawRow): string {
  const candidates = [
    row.active_plate,
    row.plate,
    row.placa,
    row.vehiculo_placa,
    row.numero_placa,
    row.placa_vehiculo,
    row.license_plate,
    row.plate_number,
    row.matricula,
  ];
  for (const candidate of candidates) {
    const s = asString(candidate, '').trim();
    if (!s || isLikelyImageValue(s) || NON_IMAGE_VALUE_RE.test(s)) continue;
    if (s.length >= 3 && s.length <= 15) {
      return s.toUpperCase();
    }
  }
  return '';
}

function pickImageUrlCandidate(...values: unknown[]): string | null {
  for (const val of values) {
    const s = asNullableString(val);
    if (!s) continue;
    if (isLikelyImageValue(s)) {
      return s;
    }
  }
  return null;
}

function extractPhoneOtpVerified(row: RawRow): boolean {
  const candidates = [
    row.telefono_verificado,
    row.celular_verificado,
    row.otp_verificado,
    row.phone_verified,
    row.is_phone_verified,
    row.verificado_otp,
    row.sms_verificado,
    row.phone_confirmed_at,
    row.telefono_otp_ok,
    row.otp_ok,
    row.telefono_confirmado,
  ];
  return candidates.some((val) => {
    if (typeof val === 'string' && DATE_ONLY_VALUE_RE.test(val.trim())) {
      return true;
    }
    return isTruthyFlag(val);
  });
}

function extractCiudad(row: RawRow): string {
  return asString(
    row.ciudad ??
      row.city ??
      row.municipio ??
      row.localidad ??
      row.zona ??
      row.ciudad_residencia ??
      row.ubicacion_ciudad,
    ''
  ).trim();
}

function extractEmergencyContact(row: RawRow): {
  nombre: string;
  telefono: string;
} {
  let nombre = asString(
    row.contacto_emergencia_nombre ??
      row.emergencia_nombre ??
      row.nombre_emergencia ??
      row.nombre_contacto_emergencia ??
      row.emergency_contact_name ??
      row.contacto_nombre,
    ''
  ).trim();
  let telefono = asString(
    row.contacto_emergencia_telefono ??
      row.emergencia_telefono ??
      row.telefono_emergencia ??
      row.telefono_contacto_emergencia ??
      row.contacto_emergencia_celular ??
      row.emergencia_celular ??
      row.emergency_contact_phone ??
      row.contacto_telefono,
    ''
  ).trim();

  const nested = parseMaybeJsonObject(
    row.contacto_emergencia ?? row.emergency_contact
  );
  if (nested) {
    if (!nombre) {
      nombre = asString(nested.nombre ?? nested.name, '').trim();
    }
    if (!telefono) {
      telefono = asString(
        nested.telefono ?? nested.celular ?? nested.phone ?? nested.tel,
        ''
      ).trim();
    }
  } else if (
    !nombre &&
    typeof row.contacto_emergencia === 'string' &&
    row.contacto_emergencia.trim()
  ) {
    nombre = row.contacto_emergencia.trim();
  }

  return { nombre, telefono };
}

function extractTermsLey1581(row: RawRow): {
  aceptados: boolean;
  fecha: string | null;
} {
  const fechaRaw =
    row.fecha_aceptacion_terminos ??
    row.terminos_aceptados_en ??
    row.terminos_fecha ??
    row.ley_1581_fecha ??
    row.habeas_data_fecha ??
    row.politica_datos_fecha ??
    row.terms_accepted_at ??
    row.privacy_accepted_at ??
    row.consentimiento_fecha;
  const fecha = asNullableString(fechaRaw);

  const acceptedFlag = [
    row.terminos_aceptados,
    row.acepto_terminos,
    row.acepta_terminos,
    row.ley_1581,
    row.ley_1581_aceptada,
    row.acepto_ley_1581,
    row.habeas_data,
    row.acepto_habeas_data,
    row.politica_datos_aceptada,
    row.datos_personales_aceptados,
    row.terminos_condiciones,
    row.terms_accepted,
    row.privacy_accepted,
    row.consentimiento_datos,
  ].some((val) => isTruthyFlag(val));

  return {
    aceptados: acceptedFlag || Boolean(fecha),
    fecha,
  };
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
        row.licencia_conduccion_url ??
        row.pase_url ??
        row.pase_conduccion_url ??
        row.foto_pase ??
        row.license_url ??
        row.license_front_url ??
        row.license_photo_url ??
        row.licencia
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.slotKey === 'licencia_frente'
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
      (p) => p.slotKey === 'licencia_reverso'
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
        row.licencia_transito_url ??
        row.foto_licencia_transito ??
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

  const placaUrl =
    pickImageUrlCandidate(
      row.plate_photo_path,
      row.placa_path,
      row.foto_placa_path,
      row.placa_en_vivo_path,
      row.foto_placa_en_vivo_path,
      row.plate_path,
      row.placa_en_vivo_url,
      row.foto_placa_en_vivo,
      row.placa_vivo_url,
      row.foto_placa_vivo,
      row.placa_url,
      row.foto_placa_url,
      row.foto_placa,
      row.placa_foto,
      row.foto_de_placa,
      row.imagen_placa,
      row.placa_imagen,
      row.evidencia_placa,
      row.captura_placa,
      row.plate_photo_url,
      row.plate_url,
      row.placa
    ) ??
    firstPhotoUrlByPredicate(extractedGallery, (p) => p.slotKey === 'placa');

  const vehiculoUrl =
    pickImageUrlCandidate(
      row.vehiculo_url,
      row.foto_vehiculo,
      row.foto_moto,
      row.vehicle_photo_url,
      row.foto_carro,
      row.vehiculo
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.slotKey === 'vehiculo'
    );

  const cedulaUrl =
    asNullableString(
      row.cedula_url ??
        row.cedula_frente_url ??
        row.foto_cedula ??
        row.foto_cedula_frente ??
        row.documento_url ??
        row.documento_frente_url ??
        row.foto_documento ??
        row.dni_url ??
        row.identidad_url
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.slotKey === 'cedula_frente'
    );

  const cedulaReversoUrl =
    asNullableString(
      row.cedula_reverso_url ??
        row.cedula_respaldo_url ??
        row.foto_cedula_reverso ??
        row.foto_cedula_respaldo ??
        row.documento_reverso_url ??
        row.dni_reverso_url
    ) ??
    firstPhotoUrlByPredicate(
      extractedGallery,
      (p) => p.slotKey === 'cedula_reverso'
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
    telefono_otp_verificado: extractPhoneOtpVerified(row),
    numero_cedula: extractCedulaNumber(row),
    ciudad: extractCiudad(row),
    contacto_emergencia_nombre: extractEmergencyContact(row).nombre,
    contacto_emergencia_telefono: extractEmergencyContact(row).telefono,
    terminos_ley_1581_aceptados: extractTermsLey1581(row).aceptados,
    terminos_ley_1581_fecha: extractTermsLey1581(row).fecha,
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
      row.marca ??
        row.moto_brand ??
        row.vehiculo_marca ??
        row.marca_vehiculo ??
        row.vehicle_make ??
        row.brand ??
        row.make,
      ''
    ),
    vehiculo_modelo: asString(
      row.modelo ??
        row.moto_model ??
        row.vehiculo_modelo ??
        row.modelo_vehiculo ??
        row.vehicle_model ??
        row.model ??
        row.linea,
      ''
    ),
    vehiculo_placa: extractPlateText(row) || 'Sin placa',
    placas_registradas: extractPlateText(row) ? [extractPlateText(row)] : [],
    vehiculo_color: asString(
      row.color ??
        row.moto_color ??
        row.vehiculo_color ??
        row.color_vehiculo ??
        row.vehicle_color,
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
    licencia_vencimiento: extractLicenseExpiryDate(row),
    soat_url: soatUrl,
    soat_vencimiento: extractSoatExpiryDate(row),
    tecnomecanica_vencimiento: extractTecnomecanicaExpiryDate(row),
    pasajero_habilitado:
      typeof row.pasajero_habilitado === 'boolean'
        ? row.pasajero_habilitado
        : typeof row.pasajero_aprobado === 'boolean'
        ? row.pasajero_aprobado
        : typeof row.passenger_approved === 'boolean'
        ? row.passenger_approved
        : null,
    tarjeta_propiedad_url: tarjetaUrl,
    placa_url: placaUrl,
    vehiculo_url: vehiculoUrl,
    cedula_url: cedulaUrl,
    cedula_reverso_url: cedulaReversoUrl,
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
    raw_vehiculo_docs: sourceTable === VEHICLE_DOCS_TABLE ? [row] : [],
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
    telefono_otp_verificado: false,
    numero_cedula: '',
    ciudad: '',
    contacto_emergencia_nombre: '',
    contacto_emergencia_telefono: '',
    terminos_ley_1581_aceptados: false,
    terminos_ley_1581_fecha: null,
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
    placas_registradas: [],
    vehiculo_color: '',
    vehiculo_tipo: '',
    vehiculo_anio: '',
    avatar_url: null,
    selfie_url: null,
    licencia_url: null,
    licencia_reverso_url: null,
    licencia_vencimiento: null,
    soat_url: null,
    soat_vencimiento: null,
    tecnomecanica_vencimiento: null,
    pasajero_habilitado: true,
    tarjeta_propiedad_url: null,
    placa_url: null,
    vehiculo_url: null,
    cedula_url: null,
    cedula_reverso_url: null,
    documentos_galeria: [],
    total_viajes: 0,
    created_at: new Date().toISOString(),
    raw_usuario: {},
    raw_vehiculo_doc: null,
    raw_vehiculo_docs: [],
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
    const idCandidates = ['uid', 'id', 'usuario_id', 'user_id'];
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

  const normalizeMatchText = (value: unknown): string =>
    asString(value, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();

  const normalizePhoneDigits = (value: unknown): string => {
    const digits = asString(value, '').replace(/\D/g, '');
    return digits.length >= 7 ? digits : '';
  };

  const normalizePlateKey = (value: unknown): string =>
    asString(value, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

  // Match vehiculos_documentos rows against driver_uid / usuario_id / any user identifier,
  // email match (row.email === user.email), or normalized plate match (row.plate / row.placa === user.active_plate).
  const DOC_OWNER_ID_COLS = [
    'driver_uid',
    'usuario_id',
    'user_id',
    'uid',
    'conductor_id',
    'owner_id',
    'driver_id',
    'propietario_id',
    'id_usuario',
    'id_conductor',
    'dueno_id',
    'profile_id',
    'auth_id',
  ];

  const USER_EXACT_ID_COLS = [
    'uid',
    'id',
    'usuario_id',
    'user_id',
    'id_usuario',
    'auth_id',
    'uuid',
  ];

  const isSafePrimaryIdMatch = (val: string): boolean => {
    // Allow UUIDs or alphanumeric IDs; avoid matching short pure-numeric autoincrement PKs like "1"
    return !/^\d{1,7}$/.test(val);
  };

  interface DocIndexEntry {
    index: number;
    rowId: string;
    filterColumn: string;
    filterValue: string;
    row: RawRow;
    email: string;
    plateKey: string;
  }

  const normalizeEmailKey = (row: RawRow): string =>
    asString(
      row.email ?? row.correo ?? row.correo_electronico ?? row.user_email ?? row.mail,
      ''
    )
      .trim()
      .toLowerCase();

  const docEntries: DocIndexEntry[] = docRows.map((dRow, index) => {
    const ownerCol =
      DOC_OWNER_ID_COLS.find(
        (col) =>
          dRow[col] !== undefined &&
          dRow[col] !== null &&
          asString(dRow[col], '').trim() !== ''
      ) || 'id';
    const filterVal = asString(dRow[ownerCol], '').trim();
    return {
      index,
      rowId: getVehicleRowUniqueId(dRow, index),
      filterColumn: ownerCol,
      filterValue: filterVal,
      row: dRow,
      email: normalizeEmailKey(dRow),
      plateKey: normalizePlateKey(extractPlateText(dRow)),
    };
  });

  const docsByExactOwnerId = new Map<string, DocIndexEntry[]>();
  const docsByEmail = new Map<string, DocIndexEntry[]>();
  const docsByPlate = new Map<string, DocIndexEntry[]>();

  const pushToMap = (
    map: Map<string, DocIndexEntry[]>,
    key: string,
    entry: DocIndexEntry
  ) => {
    if (!key) return;
    const list = map.get(key) || [];
    if (!list.some((item) => item.index === entry.index)) {
      list.push(entry);
      map.set(key, list);
    }
  };

  for (const entry of docEntries) {
    const dRow = entry.row;
    DOC_OWNER_ID_COLS.forEach((col) => {
      const rawVal = dRow[col];
      if (rawVal !== undefined && rawVal !== null) {
        const v = String(rawVal).trim().toLowerCase();
        if (v) pushToMap(docsByExactOwnerId, v, entry);
      }
    });
    const rawDocId = asString(dRow.id, '').trim().toLowerCase();
    if (rawDocId && isSafePrimaryIdMatch(rawDocId)) {
      pushToMap(docsByExactOwnerId, rawDocId, entry);
    }
    if (entry.email) {
      pushToMap(docsByEmail, entry.email, entry);
    }
    if (entry.plateKey && entry.plateKey !== 'SINPLACA') {
      pushToMap(docsByPlate, entry.plateKey, entry);
    }
  }

  vehicleDocRefMap.clear();
  userRefMap.clear();

  const users: MoxiUser[] = userRows.map((row, idx) => {
    const user = normalizeMoxiUser(row, null, 'pasajero', USERS_TABLE, idx);
    userRefMap.set(user.id, {
      idColumn: user.id_column,
      idValue: user.id,
      rawRow: row,
    });
    return user;
  });

  const matchedEntriesByUserId = new Map<string, DocIndexEntry[]>();
  const matchedDocIndices = new Set<number>();

  // Pass 1: Match by any exact user ID / UID column
  userRows.forEach((row, idx) => {
    const user = users[idx];
    const exactIds = new Set<string>();
    const cleanUserId = String(user.id || '').trim().toLowerCase();
    if (cleanUserId) exactIds.add(cleanUserId);
    USER_EXACT_ID_COLS.forEach((col) => {
      const rawVal = row[col];
      if (rawVal !== undefined && rawVal !== null) {
        const v = String(rawVal).trim().toLowerCase();
        if (v) exactIds.add(v);
      }
    });

    const hits: DocIndexEntry[] = [];
    exactIds.forEach((uid) => {
      const found = docsByExactOwnerId.get(uid) || [];
      for (const entry of found) {
        if (!hits.some((h) => h.index === entry.index)) {
          hits.push(entry);
          matchedDocIndices.add(entry.index);
        }
      }
    });

    if (hits.length > 0) {
      matchedEntriesByUserId.set(user.id, hits);
    }
  });

  // Pass 2: Link remaining unmatched rows by email (row.email === user.email)
  // or by normalized plate (row.placa === user.active_plate / vehiculo_placa)
  userRows.forEach((row, idx) => {
    const user = users[idx];
    const hits = matchedEntriesByUserId.get(user.id) || [];
    const userEmail = (user.email || normalizeEmailKey(row)).trim().toLowerCase();
    const userPlateKey = normalizePlateKey(
      row.active_plate ?? row.placa ?? user.vehiculo_placa
    );

    const addUniqueUnclaimed = (candidates: DocIndexEntry[]) => {
      for (const entry of candidates) {
        if (matchedDocIndices.has(entry.index)) continue;
        if (!hits.some((h) => h.index === entry.index)) {
          hits.push(entry);
          matchedDocIndices.add(entry.index);
        }
      }
    };

    if (userEmail) {
      addUniqueUnclaimed(docsByEmail.get(userEmail) || []);
    }
    if (userPlateKey && userPlateKey !== 'SINPLACA') {
      addUniqueUnclaimed(docsByPlate.get(userPlateKey) || []);
    }

    if (hits.length > 0) {
      matchedEntriesByUserId.set(user.id, hits);
    }
  });

  const unmatchedDocs = docEntries.filter((e) => !matchedDocIndices.has(e.index));
  if (unmatchedDocs.length > 0) {
    console.info(
      `[Moxi KYC Linking] ${unmatchedDocs.length} fila(s) en ${VEHICLE_DOCS_TABLE} sin coincidencia por ID, correo ni placa.`
    );
  }

  // Merge strictly matched vehiculos_documentos rows & build independent DriverVehicleRecord entries
  users.forEach((user, idx) => {
    const row = userRows[idx];
    const matchedEntries = matchedEntriesByUserId.get(user.id) || [];
    const combinedGallery: UserDocumentPhoto[] = [...user.documentos_galeria];
    const platesSet = new Set<string>();
    const vehicleRecords: DriverVehicleRecord[] = [];

    if (matchedEntries.length > 0) {
      user.has_vehiculo_doc = true;
      user.vehiculo_doc_filter_column = matchedEntries[0].filterColumn;
      user.vehiculo_doc_filter_value = matchedEntries[0].filterValue;
      user.raw_vehiculo_doc = matchedEntries[0].row;
      user.raw_vehiculo_docs = matchedEntries.map((m) => m.row);

      vehicleDocRefMap.set(
        user.id,
        matchedEntries.map((m) => ({
          rowId: m.rowId,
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

        // Keep admin/coordinator/moderator intact; promote pasajero ONLY when they own a matching vehicle doc row
        if (user.rol === 'pasajero') {
          user.rol = 'conductor';
        }

        if (!user.numero_cedula && docNormalized.numero_cedula) {
          user.numero_cedula = docNormalized.numero_cedula;
        }
        if (!user.ciudad && docNormalized.ciudad) {
          user.ciudad = docNormalized.ciudad;
        }
        if (!user.contacto_emergencia_nombre && docNormalized.contacto_emergencia_nombre) {
          user.contacto_emergencia_nombre = docNormalized.contacto_emergencia_nombre;
        }
        if (!user.contacto_emergencia_telefono && docNormalized.contacto_emergencia_telefono) {
          user.contacto_emergencia_telefono = docNormalized.contacto_emergencia_telefono;
        }
        if (!user.terminos_ley_1581_aceptados && docNormalized.terminos_ley_1581_aceptados) {
          user.terminos_ley_1581_aceptados = true;
          user.terminos_ley_1581_fecha = docNormalized.terminos_ley_1581_fecha;
        }

        // Scan this specific vehicle row for plate photo (explicit columns, then unused _path/_url columns in THIS row)
        let rowPlatePhoto = docNormalized.placa_url;
        if (!rowPlatePhoto) {
          for (const [colKey, colVal] of Object.entries(entry.row)) {
            if (!/(placa|plate)/i.test(colKey)) continue;
            if (typeof colVal !== 'string' || !isLikelyImageValue(colVal)) continue;
            rowPlatePhoto = colVal.trim();
            break;
          }
        }

        const rowDocs: UserDocumentPhoto[] = [...docNormalized.documentos_galeria];
        if (!rowPlatePhoto) {
          const usedRowIdentities = new Set<string>();
          rowDocs.forEach((p) => {
            if (p.slotKey !== 'placa' && p.slotKey !== 'vehiculo' && p.slotKey !== 'otro') {
              const id = canonicalizePhotoIdentity(p.rawPath || p.url);
              if (id) usedRowIdentities.add(id);
            }
          });
          const rowCandidates: Array<{ priority: number; fieldKey: string; rawPath: string }> = [];
          for (const [colKey, colVal] of Object.entries(entry.row)) {
            if (!/(?:_path|_url)$/i.test(colKey)) continue;
            if (typeof colVal !== 'string') continue;
            const trimmed = colVal.trim();
            if (!trimmed || !isLikelyImageValue(trimmed)) continue;
            const canon = canonicalizePhotoIdentity(trimmed);
            if (!canon || usedRowIdentities.has(canon)) continue;
            const priority = /(placa|plate)/i.test(colKey)
              ? 3
              : /(vehiculo|vehicle|moto|carro|taxi)/i.test(colKey)
              ? 2
              : 1;
            rowCandidates.push({ priority, fieldKey: colKey, rawPath: trimmed });
          }
          rowCandidates.sort((a, b) => b.priority - a.priority);
          if (rowCandidates[0]) {
            rowPlatePhoto = rowCandidates[0].rawPath;
            const resolved = resolveCandidateImageUrl(
              rowCandidates[0].rawPath,
              rowCandidates[0].fieldKey,
              VEHICLE_DOCS_TABLE
            );
            rowDocs.push({
              id: `${VEHICLE_DOCS_TABLE}:${entry.rowId}:${rowCandidates[0].fieldKey}`,
              fieldKey: rowCandidates[0].fieldKey,
              sourceTable: VEHICLE_DOCS_TABLE,
              category: 'vehiculo',
              slotKey: 'placa',
              label: 'Foto de placa en vivo',
              subtitle: 'Verificación visual de la matrícula',
              url: resolved?.url || rowCandidates[0].rawPath,
              rawPath: rowCandidates[0].rawPath,
              estado: 'pendiente',
              motivo_rechazo: null,
            });
          }
        }

        const vehicleCategory = detectVehicleCategoryFromRow(
          entry.row,
          docNormalized.vehiculo_placa,
          [
            rowPlatePhoto,
            docNormalized.tarjeta_propiedad_url,
            docNormalized.soat_url,
            docNormalized.vehiculo_url,
            ...rowDocs.map((d) => d.rawPath),
          ]
        );

        const rowFallbackStatus: DocumentPhotoStatus =
          docNormalized.estado_verificacion === 'aprobado'
            ? 'aprobado'
            : docNormalized.estado_verificacion === 'rechazado'
            ? 'rechazado'
            : 'pendiente';

        const vehicleOnlyDocs: UserDocumentPhoto[] = deduplicateGalleryPhotos(rowDocs)
          .filter(
            (p) =>
              p.slotKey === 'placa' ||
              p.slotKey === 'tarjeta_propiedad' ||
              p.slotKey === 'soat' ||
              p.slotKey === 'vehiculo' ||
              p.slotKey === 'otro'
          )
          .map((p) => {
            const meta = lookupPhotoStatusAndReason(
              p,
              [entry.row],
              rowFallbackStatus
            );
            return {
              ...p,
              id: `${entry.rowId}:${p.id}`,
              estado: meta.estado,
              motivo_rechazo: meta.motivo_rechazo,
              vehicleCategory,
              vehicleRowId: entry.rowId,
            };
          });

        const taggedAllDocs = rowDocs.map((p) => ({
          ...p,
          id: `${entry.rowId}:${p.id}`,
          vehicleCategory,
          vehicleRowId: entry.rowId,
        }));

        const mergedPlaca =
          docNormalized.vehiculo_placa && docNormalized.vehiculo_placa !== 'Sin placa'
            ? docNormalized.vehiculo_placa
            : user.vehiculo_placa && user.vehiculo_placa !== 'Sin placa'
            ? user.vehiculo_placa
            : 'Sin placa';
        const mergedMarca = docNormalized.vehiculo_marca || user.vehiculo_marca || '';
        const mergedModelo = docNormalized.vehiculo_modelo || user.vehiculo_modelo || '';
        const mergedColor = docNormalized.vehiculo_color || user.vehiculo_color || '';
        const mergedSoat =
          docNormalized.soat_vencimiento || user.soat_vencimiento || null;
        const mergedTecno =
          docNormalized.tecnomecanica_vencimiento ||
          user.tecnomecanica_vencimiento ||
          null;

        vehicleRecords.push({
          id: entry.rowId,
          filterColumn: entry.filterColumn,
          filterValue: entry.filterValue,
          categoria: vehicleCategory,
          tipoLabel: formatVehicleCategoryLabel(vehicleCategory),
          placa: mergedPlaca,
          marca: mergedMarca,
          modelo: mergedModelo,
          color: mergedColor,
          anio: docNormalized.vehiculo_anio || user.vehiculo_anio || '',
          estado_verificacion: docNormalized.estado_verificacion,
          motivo_rechazo: docNormalized.motivo_rechazo,
          placa_url: rowPlatePhoto,
          tarjeta_propiedad_url: docNormalized.tarjeta_propiedad_url,
          soat_url: docNormalized.soat_url,
          soat_vencimiento: mergedSoat,
          tecnomecanica_vencimiento: mergedTecno,
          licencia_url: docNormalized.licencia_url ?? user.licencia_url ?? null,
          vehiculo_url: docNormalized.vehiculo_url,
          documentos: vehicleOnlyDocs,
          rawRow: entry.row,
        });

        if (
          docNormalized.vehiculo_placa &&
          docNormalized.vehiculo_placa !== 'Sin placa'
        ) {
          platesSet.add(docNormalized.vehiculo_placa);
        }

        if (docNormalized.vehiculo_placa !== 'Sin placa') {
          if (user.vehiculo_placa === 'Sin placa' || rowPlatePhoto) {
            user.vehiculo_placa = docNormalized.vehiculo_placa;
          }
        }

        user.vehiculo_marca =
          docNormalized.vehiculo_marca || user.vehiculo_marca;
        user.vehiculo_modelo =
          docNormalized.vehiculo_modelo || user.vehiculo_modelo;
        user.vehiculo_color =
          docNormalized.vehiculo_color || user.vehiculo_color;
        user.vehiculo_tipo = docNormalized.vehiculo_tipo || formatVehicleCategoryLabel(vehicleCategory);
        user.vehiculo_anio = docNormalized.vehiculo_anio || user.vehiculo_anio;

        user.avatar_url = user.avatar_url || docNormalized.avatar_url;
        user.selfie_url = user.selfie_url || docNormalized.selfie_url;
        user.licencia_url = docNormalized.licencia_url || user.licencia_url;
        user.licencia_reverso_url =
          docNormalized.licencia_reverso_url || user.licencia_reverso_url;
        user.licencia_vencimiento =
          docNormalized.licencia_vencimiento || user.licencia_vencimiento;
        user.soat_url = docNormalized.soat_url || user.soat_url;
        user.soat_vencimiento =
          docNormalized.soat_vencimiento || user.soat_vencimiento || null;
        user.tecnomecanica_vencimiento =
          docNormalized.tecnomecanica_vencimiento || user.tecnomecanica_vencimiento || null;
        user.tarjeta_propiedad_url =
          docNormalized.tarjeta_propiedad_url || user.tarjeta_propiedad_url;
        user.placa_url = user.placa_url || rowPlatePhoto;
        user.vehiculo_url = docNormalized.vehiculo_url || user.vehiculo_url;
        user.cedula_url = docNormalized.cedula_url || user.cedula_url;
        user.cedula_reverso_url =
          docNormalized.cedula_reverso_url || user.cedula_reverso_url;

        combinedGallery.push(...taggedAllDocs);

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

    const hasUserVehicleFields = Boolean(
      (user.vehiculo_placa && user.vehiculo_placa.trim() !== '' && user.vehiculo_placa.toLowerCase() !== 'sin placa') ||
        (user.vehiculo_marca && user.vehiculo_marca.trim() !== '') ||
        (user.vehiculo_modelo && user.vehiculo_modelo.trim() !== '') ||
        (user.vehiculo_color && user.vehiculo_color.trim() !== '') ||
        Boolean(user.soat_vencimiento) ||
        Boolean(user.tecnomecanica_vencimiento)
    );

    if (matchedEntries.length === 0) {
      if (user.rol === 'pasajero' && !hasUserVehicleFields) {
        // Strictly strip any stray vehicle metadata on a passenger with no vehicle data in either table
        user.vehiculo_placa = 'Sin placa';
        user.vehiculo_marca = '';
        user.vehiculo_modelo = '';
        user.vehiculo_color = '';
        user.vehiculo_tipo = '';
        user.vehiculo_anio = '';
        user.placa_url = null;
        user.tarjeta_propiedad_url = null;
        user.soat_url = null;
        user.soat_vencimiento = null;
        user.tecnomecanica_vencimiento = null;
        user.vehiculo_url = null;
        user.licencia_url = null;
        user.licencia_reverso_url = null;
      } else if (
        user.vehiculo_placa &&
        user.vehiculo_placa.toLowerCase() !== 'sin placa'
      ) {
        platesSet.add(user.vehiculo_placa);
      }
    }

    if (
      matchedEntries.length === 0 &&
      (hasUserVehicleFields ||
        (user.rol !== 'pasajero' &&
          (user.vehiculo_placa !== 'Sin placa' ||
            Boolean(user.placa_url) ||
            Boolean(user.tarjeta_propiedad_url) ||
            Boolean(user.soat_url) ||
            Boolean(user.vehiculo_url))))
    ) {
      const fallbackCat = detectVehicleCategoryFromRow(row, user.vehiculo_placa, [
        user.placa_url,
        user.tarjeta_propiedad_url,
        user.soat_url,
        user.vehiculo_url,
      ]);
      const fallbackVehicleDocs = deduplicateGalleryPhotos(combinedGallery).filter(
        (p) =>
          p.slotKey === 'placa' ||
          p.slotKey === 'tarjeta_propiedad' ||
          p.slotKey === 'soat' ||
          p.slotKey === 'vehiculo'
      );
      vehicleRecords.push({
        id: `usuarios_${user.id}`,
        filterColumn: user.id_column || 'id',
        filterValue: user.id,
        categoria: fallbackCat,
        tipoLabel: formatVehicleCategoryLabel(fallbackCat),
        placa: user.vehiculo_placa || 'Sin placa',
        marca: user.vehiculo_marca,
        modelo: user.vehiculo_modelo,
        color: user.vehiculo_color,
        anio: user.vehiculo_anio,
        estado_verificacion: user.estado_verificacion,
        motivo_rechazo: user.motivo_rechazo,
        placa_url: user.placa_url,
        tarjeta_propiedad_url: user.tarjeta_propiedad_url,
        soat_url: user.soat_url,
        soat_vencimiento: user.soat_vencimiento ?? null,
        tecnomecanica_vencimiento: user.tecnomecanica_vencimiento ?? null,
        licencia_url: user.licencia_url,
        vehiculo_url: user.vehiculo_url,
        documentos: fallbackVehicleDocs,
        rawRow: row,
      });
    }

    user.vehiculos_registrados = vehicleRecords;

    user.placas_registradas = Array.from(platesSet);

    const fallbackPhotoStatus: DocumentPhotoStatus =
      user.estado_verificacion === 'aprobado'
        ? 'aprobado'
        : user.estado_verificacion === 'rechazado'
        ? 'rechazado'
        : 'pendiente';
    const lookupRows: RawRow[] = [
      ...matchedEntries.map((m) => m.row),
      row,
    ];

    const filteredGallery =
      user.rol === 'pasajero' && matchedEntries.length === 0
        ? combinedGallery.filter(
            (p) =>
              p.slotKey === 'avatar' ||
              p.slotKey === 'selfie' ||
              p.slotKey === 'cedula_frente' ||
              p.slotKey === 'cedula_reverso'
          )
        : combinedGallery;

    user.documentos_galeria = deduplicateGalleryPhotos(filteredGallery).map(
      (photo) => {
        const meta = lookupPhotoStatusAndReason(
          photo,
          photo.vehicleRowId
            ? [
                ...(matchedEntries
                  .filter((m) => m.rowId === photo.vehicleRowId)
                  .map((m) => m.row)),
              ]
            : lookupRows,
          fallbackPhotoStatus
        );
        return {
          ...photo,
          estado: meta.estado,
          motivo_rechazo: meta.motivo_rechazo,
        };
      }
    );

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
  });

  // Storage files and signed URLs are loaded strictly on demand when selecting a user
  // so opening Panel General never lists or signs files across all users.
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

/**
 * Picks ALL matching column names present in rawRow across every group so that
 * duplicate schema aliases (e.g. both motivo_rechazo and rejection_reason) are
 * updated together instead of only updating the first match.
 */
function pickAllExistingColumnPatch(
  rawRow: RawRow,
  fieldGroups: Array<{ candidates: string[]; value: unknown }>
): RawRow {
  const keys = Object.keys(rawRow);
  const patch: RawRow = {};
  for (const group of fieldGroups) {
    if (group.value === undefined) continue;
    for (const candidate of group.candidates) {
      if (keys.includes(candidate)) {
        patch[candidate] = group.value;
      }
    }
  }
  return patch;
}

const ALL_CANONICAL_KYC_SLOTS: KycDocumentSlotKey[] = [
  'avatar',
  'selfie',
  'cedula_frente',
  'cedula_reverso',
  'licencia_frente',
  'licencia_reverso',
  'tarjeta_propiedad',
  'soat',
  'placa',
  'vehiculo',
];

/**
 * Builds a patch that marks every existing per-photo/document status column,
 * JSON status map, and preventive-review flag on a row as approved, while
 * clearing all per-photo rejection reason columns to ''.
 */
function buildFullApprovalPhotoPatch(rawRow: RawRow): RawRow {
  const keys = Object.keys(rawRow);
  const patch: RawRow = {};
  const nowIso = new Date().toISOString();

  // Gather candidate field keys from existing photo-like columns too
  const fieldKeysFromRow = keys.filter(
    (k) =>
      /(^foto_|_url$|_path$)/i.test(k) &&
      !/(venc|expir|fecha|date|created|updated)/i.test(k)
  );

  const statusAliasSet = new Set<string>();
  const reasonAliasSet = new Set<string>();
  for (const slot of ALL_CANONICAL_KYC_SLOTS) {
    getSlotStatusAliases(slot, slot).forEach((c) => statusAliasSet.add(c));
    getSlotReasonAliases(slot, slot).forEach((c) => reasonAliasSet.add(c));
  }
  for (const fk of fieldKeysFromRow) {
    getSlotStatusAliases('otro', fk).forEach((c) => statusAliasSet.add(c));
    getSlotReasonAliases('otro', fk).forEach((c) => reasonAliasSet.add(c));
  }

  for (const col of keys) {
    const lower = col.toLowerCase();
    const currentVal = rawRow[col];

    // 1. JSON status maps
    if (JSON_STATUS_COLUMN_CANDIDATES.includes(col)) {
      const currentObj = parseMaybeJsonObject(currentVal) || {};
      const existingKeys = Object.keys(currentObj);
      const usesObjectEntries = Object.values(currentObj).some(
        (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
      );
      const merged: RawRow = {};
      const allKeys = Array.from(
        new Set([...existingKeys, ...ALL_CANONICAL_KYC_SLOTS])
      );
      for (const k of allKeys) {
        if (usesObjectEntries) {
          const prevEntry =
            typeof currentObj[k] === 'object' &&
            currentObj[k] !== null &&
            !Array.isArray(currentObj[k])
              ? (currentObj[k] as RawRow)
              : {};
          merged[k] = {
            ...prevEntry,
            estado: 'APROBADO',
            status: 'APROBADO',
            motivo: '',
            motivo_rechazo: '',
            updated_at: nowIso,
          };
        } else {
          merged[k] = 'APROBADO';
        }
      }
      patch[col] = merged;
      continue;
    }

    // 2. Explicit per-photo rejection reason columns
    if (reasonAliasSet.has(col)) {
      patch[col] = '';
      continue;
    }

    // 3. Explicit per-photo status / approved booleans
    if (statusAliasSet.has(col)) {
      const isBoolCol =
        /_(aprobado|aprobada|verificado|verificada)$/i.test(lower) ||
        typeof currentVal === 'boolean';
      patch[col] = isBoolCol ? true : 'APROBADO';
      continue;
    }

    // 4. Preventive photo-review / pending-change flags (always clear to false even if currently null)
    if (
      /(cambio_foto_en_revision|foto_en_revision|pending_photo_review|photo_review_pending|foto_pendiente|revision_pendiente|cambio_pendiente|bloqueo_preventivo|preventive_block|en_revision)/i.test(
        lower
      )
    ) {
      patch[col] = false;
      continue;
    }

    // 4b. Rejected / pending document arrays & counters
    if (
      /(documentos_rechazados|fotos_rechazadas|rejected_documents|rejected_photos|fotos_pendientes|documentos_pendientes|pending_docs|pending_documents|pending_photos)/i.test(
        lower
      )
    ) {
      if (typeof currentVal === 'number') {
        patch[col] = 0;
      } else {
        patch[col] = [];
      }
      continue;
    }

    // 5. Fallback heuristic for any remaining per-document status/approval column (including nullable columns)
    const looksLikeDocOrPhoto =
      /(foto|photo|doc|documento|selfie|avatar|cedula|licencia|pase|soat|tarjeta|placa|vehiculo|moto|carro|taxi|perfil|rostro|dni|matricula|poliza|seguro|profile_live|driver_license|property_card|plate_photo|vehicle_photo|selfie_with_id|id_front|id_back)/i.test(
        lower
      );
    const looksExcluded =
      /(url|path|venc|expir|fecha|date|file|mime|size|width|height|motivo|razon|reason|observ|nota)/i.test(
        lower
      );
    if (looksLikeDocOrPhoto && !looksExcluded) {
      if (typeof currentVal === 'boolean') {
        if (/(revision|pendiente|pending|rechaz|denied|blocked)/i.test(lower)) {
          patch[col] = false;
        } else if (/(aprobad|verific|approved|verified)/i.test(lower)) {
          patch[col] = true;
        }
      } else if (/(estado|status)/i.test(lower)) {
        patch[col] = 'APROBADO';
      }
    }
  }

  return patch;
}

/**
 * Updates a Supabase row and resiliently strips any column reported missing by
 * PostgREST/Postgres so explicit safety fields (like rejection_reason: '') can
 * always be attempted even when absent from the cached row projection.
 */
async function applyResilientRowUpdate(
  table: string,
  filterCol: string,
  filterVal: string,
  initialPatch: RawRow,
  label: string
): Promise<{ ok: boolean; appliedPatch: RawRow }> {
  const working: RawRow = { ...initialPatch };
  if (Object.keys(working).length === 0) {
    return { ok: false, appliedPatch: {} };
  }
  const supabase = getSupabaseClient();
  const maxAttempts = Math.min(Object.keys(working).length + 2, 16);

  const effectiveCol = table === USERS_TABLE ? 'uid' : filterCol;
  const effectiveVal = filterVal;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (Object.keys(working).length === 0) {
      return { ok: false, appliedPatch: {} };
    }
    const { data, error } = await withTimeout(
      supabase.from(table).update(working).eq(effectiveCol, effectiveVal).select(),
      10000,
      label
    );
    if (!error) {
      if (table === USERS_TABLE && Array.isArray(data) && data.length === 0) {
        throw new Error(`Error en Supabase: No se encontró ningún usuario con uid = '${effectiveVal}' (0 filas actualizadas).`);
      }
      return { ok: true, appliedPatch: working };
    }
    if (isTableNotFoundError(error)) {
      return { ok: false, appliedPatch: {} };
    }
    const missingCol = extractMissingColumnName(error);
    if (missingCol && missingCol in working) {
      delete working[missingCol];
      continue;
    }
    throw new Error(formatPostgrestError(table, error));
  }

  return { ok: false, appliedPatch: {} };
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

  const effectiveCol = table === USERS_TABLE ? 'uid' : filterCol;

  const { data, error } = await withTimeout(
    supabase.from(table).update(patchToSend).eq(effectiveCol, filterVal).select(),
    10000,
    label
  );

  if (error) {
    if (isTableNotFoundError(error)) return false;
    throw new Error(formatPostgrestError(table, error));
  }
  if (table === USERS_TABLE && Array.isArray(data) && data.length === 0) {
    throw new Error(`Error en Supabase: No se encontró ningún usuario con uid = '${filterVal}' (0 filas actualizadas).`);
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
      value: '',
    },
  ];

  // Ensure ALL matching status/boolean/reason columns are updated, including rejection_reason: ''
  const userPatch: RawRow = {
    ...pickAllExistingColumnPatch(rawRow, statusGroups),
    ...buildFullApprovalPhotoPatch(rawRow),
    rejection_reason: '',
  };
  if (Object.keys(userPatch).length > 0 || !vehicleDocRefMap.has(driverId)) {
    const res = await applyResilientRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      userPatch,
      `Aprobación en ${USERS_TABLE}`
    );
    if (res.ok && ref?.rawRow) {
      Object.assign(ref.rawRow, res.appliedPatch);
    }
  }

  const docRefs = vehicleDocRefMap.get(driverId) || [];
  for (const docRef of docRefs) {
    const docPatch: RawRow = {
      ...pickAllExistingColumnPatch(docRef.rawRow, statusGroups),
      ...buildFullApprovalPhotoPatch(docRef.rawRow),
      verification_status: 'APROBADO',
      rejection_reason: '',
      documentos_rechazados: [],
      foto_en_revision: false,
    };
    const res = await applyResilientRowUpdate(
      VEHICLE_DOCS_TABLE,
      docRef.filterColumn,
      docRef.filterValue,
      Object.keys(docPatch).length > 0
        ? docPatch
        : {
            verification_status: 'APROBADO',
            estado_verificacion: 'aprobado',
            motivo_rechazo: '',
            rejection_reason: '',
          },
      `Aprobación en ${VEHICLE_DOCS_TABLE}`
    );
    if (res.ok) {
      Object.assign(docRef.rawRow, res.appliedPatch);
    }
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
  const targetEmail = asString(
    rawRow.email ?? rawRow.correo ?? rawRow.correo_electronico,
    ''
  );
  if (
    isProtectedSuperAdminAccount({ email: targetEmail, raw_usuario: rawRow }) &&
    newRole !== 'admin'
  ) {
    throw new Error(
      'Cuenta Principal Blindada (SUPER_ADMIN): no se puede quitar el rol de Administrador.'
    );
  }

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
  payload: UserDetailsUpdatePayload,
  options?: { actor?: MoxiUser | null }
): Promise<{ updatedUser: MoxiUser; updatedTables: string[] }> {
  const isTargetSuperAdmin = isProtectedSuperAdminAccount(user);
  const isActorSelf = Boolean(options?.actor && options.actor.id === user.id);

  // Shield SUPER_ADMIN ONLY from losing admin role or being blocked by other users.
  // Operational driver verification status changes remain fully allowed.
  const effectivePayload: UserDetailsUpdatePayload = {
    ...payload,
    rol: isTargetSuperAdmin ? 'admin' : payload.rol,
    bloqueado: isTargetSuperAdmin && !isActorSelf ? false : payload.bloqueado,
    motivo_rechazo:
      payload.estado_verificacion === 'rechazado'
        ? payload.motivo_rechazo ?? ''
        : '',
  };

  if (isTargetSuperAdmin && payload.rol !== 'admin') {
    throw new Error(
      'Cuenta Principal Blindada (SUPER_ADMIN): no se puede quitar el rol de Administrador.'
    );
  }
  if (isTargetSuperAdmin && payload.bloqueado && !isActorSelf) {
    throw new Error(
      'Cuenta Principal Blindada (SUPER_ADMIN): otros usuarios no pueden bloquear esta cuenta.'
    );
  }

  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const docRefs = vehicleDocRefMap.get(user.id) || [];
  const updatedTables: string[] = [];

  const userFieldGroups: Array<{ candidates: string[]; value: unknown }> = [
    {
      candidates: ['nombre_completo', 'nombre', 'full_name', 'display_name', 'name', 'username'],
      value: effectivePayload.nombre.trim(),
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
      candidates: ['ciudad', 'city', 'municipio', 'localidad', 'ciudad_residencia'],
      value: payload.ciudad !== undefined ? payload.ciudad.trim() || null : undefined,
    },
    {
      candidates: [
        'contacto_emergencia_nombre',
        'emergencia_nombre',
        'nombre_emergencia',
        'nombre_contacto_emergencia',
        'emergency_contact_name',
      ],
      value:
        payload.contacto_emergencia_nombre !== undefined
          ? payload.contacto_emergencia_nombre.trim() || null
          : undefined,
    },
    {
      candidates: [
        'contacto_emergencia_telefono',
        'emergencia_telefono',
        'telefono_emergencia',
        'telefono_contacto_emergencia',
        'emergency_contact_phone',
      ],
      value:
        payload.contacto_emergencia_telefono !== undefined
          ? payload.contacto_emergencia_telefono.trim() || null
          : undefined,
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
      value: effectivePayload.bloqueado,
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
      value: effectivePayload.estado_verificacion,
    },
    {
      candidates: ['verificado', 'verified', 'aprobado', 'is_approved', 'documentos_aprobados'],
      value: effectivePayload.estado_verificacion === 'aprobado',
    },
    {
      candidates: ['motivo_rechazo', 'rejection_reason', 'razon_rechazo', 'observaciones'],
      value: effectivePayload.motivo_rechazo ?? '',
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
      candidates: ['tarjeta_propiedad_url', 'foto_tarjeta_propiedad', 'licencia_transito_url', 'foto_licencia_transito', 'matricula_url', 'foto_matricula', 'ownership_card_url', 'tarjeta_propiedad'],
      value: payload.tarjeta_propiedad_url,
    },
    {
      candidates: [
        'plate_photo_path',
        'placa_path',
        'foto_placa_path',
        'placa_en_vivo_path',
        'foto_placa_en_vivo_path',
        'plate_path',
        'placa_en_vivo_url',
        'foto_placa_en_vivo',
        'placa_url',
        'foto_placa_url',
        'foto_placa',
        'imagen_placa',
        'plate_photo_url',
      ],
      value: payload.placa_url,
    },
    {
      candidates: LICENSE_EXPIRY_COLUMN_CANDIDATES,
      value: payload.licencia_vencimiento,
    },
    {
      candidates: ['vehiculo_url', 'foto_vehiculo', 'foto_moto', 'vehicle_photo_url', 'foto_carro', 'vehiculo'],
      value: payload.vehiculo_url,
    },
    {
      candidates: ['cedula_url', 'cedula_frente_url', 'foto_cedula', 'foto_cedula_frente', 'documento_url', 'documento_frente_url', 'foto_documento', 'dni_url', 'identidad_url'],
      value: payload.cedula_url,
    },
    {
      candidates: ['cedula_reverso_url', 'cedula_respaldo_url', 'foto_cedula_reverso', 'foto_cedula_respaldo', 'documento_reverso_url', 'dni_reverso_url'],
      value: payload.cedula_reverso_url,
    },
  ];

  const pickSafeCedulaPatch = (rawRow: RawRow): RawRow => {
    if (payload.numero_cedula === undefined) return {};
    const keys = Object.keys(rawRow);
    // Avoid overwriting a column named `cedula`/`documento` if it currently stores an image URL or path
    const safeCol = CEDULA_NUMBER_COLUMN_CANDIDATES.find(
      (c) => keys.includes(c) && !isLikelyImageValue(rawRow[c])
    );
    if (!safeCol) return {};
    return { [safeCol]: payload.numero_cedula.trim() || null };
  };

  const userPatch: RawRow = {
    ...pickAllExistingColumnPatch(rawUsuario, userFieldGroups),
    ...pickSafeCedulaPatch(rawUsuario),
    ...(effectivePayload.estado_verificacion !== 'rechazado'
      ? { rejection_reason: '' }
      : {}),
    ...(effectivePayload.estado_verificacion === 'aprobado'
      ? buildFullApprovalPhotoPatch(rawUsuario)
      : {}),
  };
  if (Object.keys(userPatch).length > 0) {
    const res = await applyResilientRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      userPatch,
      `Actualización de datos en ${USERS_TABLE}`
    );
    if (res.ok) {
      updatedTables.push(USERS_TABLE);
      if (ref?.rawRow) Object.assign(ref.rawRow, res.appliedPatch);
    }
  }

  for (const docRef of docRefs) {
    const docPatch = {
      ...pickExistingColumnPatch(docRef.rawRow, userFieldGroups),
      ...pickSafeCedulaPatch(docRef.rawRow),
    };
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
    slotKey: KycDocumentSlotKey,
    fieldKey: string,
    label: string,
    subtitle: string,
    sourceTable: string
  ) => {
    if (!url || !url.trim()) return;
    const prev = user.documentos_galeria.find((d) => d.slotKey === slotKey);
    rebuiltGallery.push({
      id: `${sourceTable}:${fieldKey}`,
      fieldKey,
      sourceTable,
      category,
      slotKey,
      label,
      subtitle,
      url: url.trim(),
      rawPath: url.trim(),
      estado: prev?.estado ?? 'pendiente',
      motivo_rechazo: prev?.motivo_rechazo ?? null,
    });
  };

  pushManual(
    payload.avatar_url,
    'perfil',
    'avatar',
    'foto_perfil',
    'Foto de perfil',
    'Imagen principal de la cuenta',
    USERS_TABLE
  );
  pushManual(
    payload.selfie_url,
    'perfil',
    'selfie',
    'selfie_url',
    'Selfie de verificación',
    'Identidad facial registrada',
    USERS_TABLE
  );
  pushManual(
    payload.cedula_url,
    'identidad',
    'cedula_frente',
    'cedula_frente_url',
    'Cédula / Documento (Frente)',
    'Anverso del documento oficial',
    USERS_TABLE
  );
  pushManual(
    payload.cedula_reverso_url ?? user.cedula_reverso_url,
    'identidad',
    'cedula_reverso',
    'cedula_reverso_url',
    'Cédula / Documento (Respaldo)',
    'Reverso y código de verificación',
    USERS_TABLE
  );
  pushManual(
    payload.licencia_url,
    'licencia',
    'licencia_frente',
    'licencia_frente',
    'Licencia de conducción (Frente)',
    'Frente, categoría y vigencia',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.licencia_reverso_url,
    'licencia',
    'licencia_reverso',
    'licencia_reverso',
    'Licencia de conducción (Respaldo)',
    'Restricciones y categoría al respaldo',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.tarjeta_propiedad_url,
    'tarjeta_propiedad',
    'tarjeta_propiedad',
    'tarjeta_propiedad',
    'Tarjeta de propiedad / Matrícula',
    'Datos del vehículo y propietario',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.soat_url,
    'soat',
    'soat',
    'soat_url',
    'Póliza SOAT / Seguro',
    'Vigencia y número de póliza',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.placa_url ?? user.placa_url,
    'vehiculo',
    'placa',
    'placa_en_vivo_url',
    'Foto de placa en vivo',
    'Verificación visual de la matrícula',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );
  pushManual(
    payload.vehiculo_url,
    'vehiculo',
    'vehiculo',
    'foto_vehiculo',
    'Foto del vehículo / moto',
    'Vista exterior del vehículo registrado',
    docRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE
  );

  // Preserve any extra auto-detected images that weren't explicitly cleared
  const updatedUser: MoxiUser = {
    ...user,
    nombre: payload.nombre.trim() || user.nombre,
    email: payload.email.trim(),
    telefono: payload.telefono.trim() || 'No registrado',
    numero_cedula:
      payload.numero_cedula !== undefined
        ? payload.numero_cedula.trim()
        : user.numero_cedula,
    ciudad: payload.ciudad !== undefined ? payload.ciudad.trim() : user.ciudad,
    contacto_emergencia_nombre:
      payload.contacto_emergencia_nombre !== undefined
        ? payload.contacto_emergencia_nombre.trim()
        : user.contacto_emergencia_nombre,
    contacto_emergencia_telefono:
      payload.contacto_emergencia_telefono !== undefined
        ? payload.contacto_emergencia_telefono.trim()
        : user.contacto_emergencia_telefono,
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
    licencia_vencimiento:
      payload.licencia_vencimiento !== undefined
        ? payload.licencia_vencimiento
        : user.licencia_vencimiento,
    soat_url: payload.soat_url,
    tarjeta_propiedad_url: payload.tarjeta_propiedad_url,
    placa_url: payload.placa_url !== undefined ? payload.placa_url : user.placa_url,
    vehiculo_url: payload.vehiculo_url,
    cedula_url: payload.cedula_url,
    cedula_reverso_url: payload.cedula_reverso_url ?? user.cedula_reverso_url,
    documentos_galeria: deduplicateGalleryPhotos([
      ...rebuiltGallery,
      ...user.documentos_galeria.filter((d) => d.category === 'otro'),
    ]),
    raw_usuario: updatedRawUsuario,
    raw_vehiculo_doc: docRefs[0]?.rawRow ?? user.raw_vehiculo_doc,
  };

  return { updatedUser, updatedTables };
}

/**
 * Updates approval/rejection status for an individual KYC photo across existing
 * per-document columns or JSON maps in vehiculos_documentos and usuarios.
 */
export async function updateIndividualDocumentStatus(
  user: MoxiUser,
  photo: Pick<
    UserDocumentPhoto,
    'fieldKey' | 'slotKey' | 'label' | 'sourceTable' | 'vehicleRowId' | 'vehicleCategory'
  >,
  status: DocumentPhotoStatus,
  reason?: string
): Promise<{
  updatedTables: string[];
  updatedUserPatch: Partial<MoxiUser>;
  persistedPerPhoto: boolean;
}> {
  const cleanReason = (reason || '').trim();
  const ref = userRefMap.get(user.id);
  const { filterCol: idCol, filterVal: idVal } = resolveUsuarioFilter(
    user.id,
    ref,
    user
  );
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const allDocRefs = vehicleDocRefMap.get(user.id) || [];
  // Scope strictly to the target vehicle row when approving/denying a document inside Moto, Carro, or Taxi
  const scopedDocRefs = photo.vehicleRowId
    ? allDocRefs.filter((r) => r.rowId === photo.vehicleRowId)
    : allDocRefs;

  const isPlateApproval =
    status === 'aprobado' && photo.slotKey === 'placa';

  const statusCols = getSlotStatusAliases(photo.slotKey, photo.fieldKey);
  const reasonCols = getSlotReasonAliases(photo.slotKey, photo.fieldKey);
  const updatedTables: string[] = [];
  let persistedPerPhoto = false;

  const tryBuildPatchForRow = (rawRow: RawRow): RawRow => {
    const keys = Object.keys(rawRow);
    const patch: RawRow = {};

    const statusMatch = statusCols.find((c) => keys.includes(c));
    if (statusMatch) {
      const isBoolCol =
        /_(aprobado|aprobada|verificado|verificada)$/i.test(statusMatch) ||
        typeof rawRow[statusMatch] === 'boolean';
      patch[statusMatch] = isBoolCol ? status === 'aprobado' : status;
      persistedPerPhoto = true;
    }

    const reasonMatch = reasonCols.find((c) => keys.includes(c));
    if (reasonMatch) {
      patch[reasonMatch] = status === 'rechazado' ? cleanReason || 'Foto rechazada' : null;
      persistedPerPhoto = true;
    }

    const jsonMatch = JSON_STATUS_COLUMN_CANDIDATES.find((c) => keys.includes(c));
    if (jsonMatch) {
      const currentObj = parseMaybeJsonObject(rawRow[jsonMatch]) || {};
      const keyToStore = photo.fieldKey || photo.slotKey;
      const sampleVal = Object.values(currentObj)[0];
      const nextEntry =
        typeof sampleVal === 'object' && sampleVal !== null
          ? {
              estado: status,
              motivo: status === 'rechazado' ? cleanReason || null : null,
              updated_at: new Date().toISOString(),
            }
          : status;
      patch[jsonMatch] = {
        ...currentObj,
        [keyToStore]: nextEntry,
        [photo.slotKey]: nextEntry,
      };
      persistedPerPhoto = true;
    }

    return patch;
  };

  const applyPatchToRow = async (
    table: string,
    filterCol: string,
    filterVal: string,
    rawRow: RawRow,
    patch: RawRow
  ) => {
    if (Object.keys(patch).length === 0) return false;
    const supabase = getSupabaseClient();
    const { error } = await withTimeout(
      supabase.from(table).update(patch).eq(filterCol, filterVal),
      10000,
      `Actualización KYC (${photo.label}) en ${table}`
    );
    if (error) {
      if (isTableNotFoundError(error)) return false;
      throw new Error(formatPostgrestError(table, error));
    }
    Object.assign(rawRow, patch);
    if (!updatedTables.includes(table)) updatedTables.push(table);
    return true;
  };

  for (const docRef of scopedDocRefs) {
    const patch: RawRow = {
      ...tryBuildPatchForRow(docRef.rawRow),
      ...(isPlateApproval
        ? {
            verification_status: 'APROBADO',
            account_status: 'APROBADO',
            estado_verificacion: 'VERIFICADO',
            rejection_reason: '',
            documentos_rechazados: [],
            foto_en_revision: false,
          }
        : {}),
    };
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    if (isPlateApproval) {
      const res = await applyResilientRowUpdate(
        VEHICLE_DOCS_TABLE,
        rowIdCol,
        rowIdVal,
        patch,
        `Aprobación de foto de placa en ${VEHICLE_DOCS_TABLE}`
      );
      if (res.ok) {
        Object.assign(docRef.rawRow, res.appliedPatch);
        if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
          updatedTables.push(VEHICLE_DOCS_TABLE);
        }
        persistedPerPhoto = true;
      }
    } else {
      await applyPatchToRow(
        VEHICLE_DOCS_TABLE,
        rowIdCol,
        rowIdVal,
        docRef.rawRow,
        patch
      );
    }
  }

  let nextEstadoVerificacion = user.estado_verificacion;
  let nextMotivo = user.motivo_rechazo;

  // When approving the live plate photo, also update usuarios immediately so the mobile app clears 'FOTO EN REVISIÓN'
  if (isPlateApproval) {
    const plateUserPatch: RawRow = {
      ...tryBuildPatchForRow(rawUsuario),
      ...buildFullApprovalPhotoPatch(rawUsuario),
      account_status: 'APROBADO',
      estado_verificacion: 'VERIFICADO',
      es_conductor: true,
      rejection_reason: '',
      documentos_rechazados: [],
      foto_en_revision: false,
    };
    const res = await applyResilientRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      plateUserPatch,
      `Aprobación de conductor por foto de placa en ${USERS_TABLE}`
    );
    if (res.ok) {
      Object.assign(rawUsuario, res.appliedPatch);
      if (ref?.rawRow && ref.rawRow !== rawUsuario) {
        Object.assign(ref.rawRow, res.appliedPatch);
      }
      if (!updatedTables.includes(USERS_TABLE)) updatedTables.push(USERS_TABLE);
      persistedPerPhoto = true;
    }
    nextEstadoVerificacion = 'aprobado';
    nextMotivo = '';
  } else if (!photo.vehicleRowId) {
    const userPatch = tryBuildPatchForRow(rawUsuario);
    await applyPatchToRow(USERS_TABLE, idCol, idVal, rawUsuario, userPatch);
  }

  if (!persistedPerPhoto && status === 'rechazado') {
    const note = cleanReason
      ? `${photo.label}: ${cleanReason}`
      : `${photo.label}: Foto negada / rechazada`;
    const fallbackGroups = [
      {
        candidates: [
          'motivo_rechazo',
          'rejection_reason',
          'razon_rechazo',
          'observaciones',
        ],
        value: note,
      },
      {
        candidates: [
          'estado_verificacion',
          'verification_status',
          'estado_aprobacion',
          'estado_documentos',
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
    ];

    for (const docRef of scopedDocRefs) {
      const p = pickExistingColumnPatch(docRef.rawRow, fallbackGroups);
      const rowIdCol =
        docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
          ? 'id'
          : docRef.filterColumn;
      const rowIdVal =
        rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
      if (await applyPatchToRow(VEHICLE_DOCS_TABLE, rowIdCol, rowIdVal, docRef.rawRow, p)) {
        if (!photo.vehicleRowId) {
          nextEstadoVerificacion = 'rechazado';
          nextMotivo = note;
        }
      }
    }

    if (!photo.vehicleRowId) {
      const up = pickExistingColumnPatch(rawUsuario, fallbackGroups);
      if (await applyPatchToRow(USERS_TABLE, idCol, idVal, rawUsuario, up)) {
        nextEstadoVerificacion = 'rechazado';
        nextMotivo = note;
      }
    }
  }

  const updatedGallery = user.documentos_galeria.map((item) => {
    const matchesTarget = photo.vehicleRowId
      ? item.vehicleRowId === photo.vehicleRowId &&
        (item.fieldKey === photo.fieldKey || item.slotKey === photo.slotKey)
      : item.fieldKey === photo.fieldKey || item.slotKey === photo.slotKey;
    if (matchesTarget) {
      return {
        ...item,
        estado: status,
        motivo_rechazo:
          status === 'rechazado' ? cleanReason || 'Foto rechazada' : null,
      };
    }
    return item;
  });

  const updatedVehicles = (user.vehiculos_registrados || []).map((vehicle) => {
    if (photo.vehicleRowId && vehicle.id !== photo.vehicleRowId) return vehicle;
    if (!photo.vehicleRowId) return vehicle;
    const nextDocs = vehicle.documentos.map((doc) => {
      if (doc.fieldKey === photo.fieldKey || doc.slotKey === photo.slotKey) {
        return {
          ...doc,
          estado: status,
          motivo_rechazo:
            status === 'rechazado' ? cleanReason || 'Foto rechazada' : null,
        };
      }
      return doc;
    });
    const nextVehicleStatus: VerificationStatus =
      status === 'rechazado'
        ? 'rechazado'
        : isPlateApproval ||
          (nextDocs.length > 0 && nextDocs.every((d) => d.estado === 'aprobado'))
        ? 'aprobado'
        : vehicle.estado_verificacion;
    return {
      ...vehicle,
      documentos: nextDocs,
      estado_verificacion: nextVehicleStatus,
      motivo_rechazo:
        status === 'rechazado'
          ? `${photo.label}: ${cleanReason || 'Foto rechazada'}`
          : nextVehicleStatus === 'aprobado'
          ? ''
          : vehicle.motivo_rechazo,
    };
  });

  return {
    updatedTables,
    persistedPerPhoto,
    updatedUserPatch: {
      documentos_galeria: updatedGallery,
      vehiculos_registrados: updatedVehicles,
      estado_verificacion: nextEstadoVerificacion,
      motivo_rechazo: nextMotivo,
      ...(isPlateApproval && user.rol === 'pasajero'
        ? { rol: 'conductor' as MoxiUser['rol'] }
        : {}),
      raw_usuario: { ...rawUsuario },
      raw_vehiculo_doc: allDocRefs[0]?.rawRow ? { ...allDocRefs[0].rawRow } : user.raw_vehiculo_doc,
      raw_vehiculo_docs: allDocRefs.map((d) => ({ ...d.rawRow })),
    },
  };
}

/**
 * Updates the driver license expiration date across existing columns of
 * vehiculos_documentos and/or usuarios.
 */
export async function updateDriverLicenseExpiry(
  user: MoxiUser,
  expiryDate: string | null
): Promise<{ updatedTables: string[]; persisted: boolean }> {
  const cleanDate = normalizeDateInputValue(expiryDate);
  const ref = userRefMap.get(user.id);
  const { filterCol: idCol, filterVal: idVal } = resolveUsuarioFilter(
    user.id,
    ref,
    user
  );
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const docRefs = vehicleDocRefMap.get(user.id) || [];
  const updatedTables: string[] = [];
  let persisted = false;

  const groups = [
    {
      candidates: LICENSE_EXPIRY_COLUMN_CANDIDATES,
      value: cleanDate,
      fallbacks: ['licencia_vencimiento'],
    },
  ];

  for (const docRef of docRefs) {
    const patch: RawRow = {
      ...buildAllVehiclePatchForRow(docRef.rawRow, groups),
      licencia_vencimiento: cleanDate,
    };
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    const res = await applyResilientRowUpdate(
      VEHICLE_DOCS_TABLE,
      rowIdCol,
      rowIdVal,
      patch,
      `Actualización de vigencia de licencia en ${VEHICLE_DOCS_TABLE}`
    );
    if (res.ok) {
      Object.assign(docRef.rawRow, res.appliedPatch);
      if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
        updatedTables.push(VEHICLE_DOCS_TABLE);
      }
      persisted = true;
    }
  }

  const userPatch: RawRow = {
    ...buildAllVehiclePatchForRow(rawUsuario, groups),
    licencia_vencimiento: cleanDate,
  };
  const res = await applyResilientRowUpdate(
    USERS_TABLE,
    idCol,
    idVal,
    userPatch,
    `Actualización de vigencia de licencia en ${USERS_TABLE}`
  );
  if (res.ok) {
    if (ref?.rawRow) Object.assign(ref.rawRow, res.appliedPatch);
    if (!updatedTables.includes(USERS_TABLE)) updatedTables.push(USERS_TABLE);
    persisted = true;
  }

  return { updatedTables, persisted };
}

/**
 * Updates the SOAT expiration date on a specific vehiculos_documentos row
 * (or user's rows / usuarios fallback) and returns updated user patch.
 */
export async function updateVehicleSoatExpiry(
  user: MoxiUser,
  vehicleRowId: string | undefined,
  expiryDate: string | null
): Promise<{
  updatedTables: string[];
  persisted: boolean;
  updatedUserPatch: Partial<MoxiUser>;
}> {
  const cleanDate = normalizeDateInputValue(expiryDate);
  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const allDocRefs = vehicleDocRefMap.get(user.id) || [];
  const scopedDocRefs = vehicleRowId
    ? allDocRefs.filter((r) => r.rowId === vehicleRowId)
    : allDocRefs;
  const updatedTables: string[] = [];
  let persisted = false;

  const groups = [
    { candidates: SOAT_EXPIRY_COLUMN_CANDIDATES, value: cleanDate },
  ];

  for (const docRef of scopedDocRefs) {
    const patch = pickExistingColumnPatch(docRef.rawRow, groups);
    if (Object.keys(patch).length > 0) {
      const rowIdCol =
        docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
          ? 'id'
          : docRef.filterColumn;
      const rowIdVal =
        rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
      const ok = await applySafeRowUpdate(
        VEHICLE_DOCS_TABLE,
        rowIdCol,
        rowIdVal,
        docRef.rawRow,
        groups,
        patch,
        `Actualización de vigencia SOAT en ${VEHICLE_DOCS_TABLE}`
      );
      if (ok) {
        Object.assign(docRef.rawRow, patch);
        if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
          updatedTables.push(VEHICLE_DOCS_TABLE);
        }
        persisted = true;
      }
    }
  }

  const userPatch = pickExistingColumnPatch(rawUsuario, groups);
  if (Object.keys(userPatch).length > 0) {
    const ok = await applySafeRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      rawUsuario,
      groups,
      userPatch,
      `Actualización de vigencia SOAT en ${USERS_TABLE}`
    );
    if (ok) {
      if (ref?.rawRow) Object.assign(ref.rawRow, userPatch);
      if (!updatedTables.includes(USERS_TABLE)) updatedTables.push(USERS_TABLE);
      persisted = true;
    }
  }

  const nextVehicles = (user.vehiculos_registrados || []).map((v) => {
    if (vehicleRowId && v.id !== vehicleRowId) return v;
    return { ...v, soat_vencimiento: cleanDate };
  });

  return {
    updatedTables,
    persisted,
    updatedUserPatch: {
      soat_vencimiento: cleanDate,
      vehiculos_registrados: nextVehicles,
    },
  };
}

function extractMissingColumnName(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { message?: string; details?: string };
  const text = `${e.message || ''} ${e.details || ''}`;
  const pgrstMatch = text.match(/could not find the ['"]?([a-zA-Z0-9_]+)['"]? column/i);
  if (pgrstMatch?.[1]) return pgrstMatch[1];
  const pgMatch = text.match(/column\s+(?:[a-zA-Z0-9_]+\.)?['"]?([a-zA-Z0-9_]+)['"]?\s+does not exist/i);
  if (pgMatch?.[1]) return pgMatch[1];
  return null;
}

async function insertVehicleDocRowResilient(
  user: MoxiUser,
  fieldGroups: Array<{ candidates: string[]; value: unknown }>,
  categoria: VehicleCategory
): Promise<RawRow | null> {
  const supabase = getSupabaseClient();

  // Discover real column names from any cached vehiculos_documentos row (keys only)
  let knownKeys: string[] = [];
  for (const refs of vehicleDocRefMap.values()) {
    if (refs.length > 0 && refs[0]?.rawRow) {
      knownKeys = Object.keys(refs[0].rawRow);
      break;
    }
  }
  if (knownKeys.length === 0) {
    try {
      const { data } = await withTimeout(
        supabase.from(VEHICLE_DOCS_TABLE).select('*').limit(1),
        6000,
        `Lectura de columnas de ${VEHICLE_DOCS_TABLE}`
      );
      if (Array.isArray(data) && data.length > 0 && data[0] && typeof data[0] === 'object') {
        knownKeys = Object.keys(data[0] as RawRow);
      }
    } catch {
      // Fallback to default candidates below
    }
  }

  const ref = userRefMap.get(user.id);
  const { filterVal: userUid } = resolveUsuarioFilter(user.id, ref, user);

  const fkCandidates = ['driver_uid', 'usuario_id', 'uid', 'user_id', 'conductor_id', 'owner_id', 'propietario_id', 'driver_id'];
  const fkCol =
    (user.vehiculo_doc_filter_column &&
      (knownKeys.length === 0 || knownKeys.includes(user.vehiculo_doc_filter_column))
      ? user.vehiculo_doc_filter_column
      : null) ||
    fkCandidates.find((c) => knownKeys.includes(c)) ||
    'driver_uid';

  const typeCandidates = ['tipo_vehiculo', 'vehiculo_tipo', 'categoria', 'categoria_vehiculo', 'vehicle_type', 'tipo'];
  const typeCol = typeCandidates.find((c) => knownKeys.includes(c)) || 'tipo_vehiculo';

  const payload: RawRow = {
    [fkCol]: fkCol === 'driver_uid' || fkCol === 'uid' ? userUid : user.id,
    [typeCol]: categoria,
  };
  if (knownKeys.includes('driver_uid') && fkCol !== 'driver_uid') {
    payload.driver_uid = userUid;
  }
  if (knownKeys.includes('uid') && fkCol !== 'uid') {
    payload.uid = userUid;
  }

  if (knownKeys.length > 0) {
    const matched = pickAllExistingColumnPatch(
      knownKeys.reduce<RawRow>((acc, k) => {
        acc[k] = null;
        return acc;
      }, {}),
      fieldGroups
    );
    Object.assign(payload, matched);
  } else {
    for (const group of fieldGroups) {
      if (group.value === undefined) continue;
      // Prefer standard schema names for vehiculos_documentos
      const col = group.candidates[0];
      if (col) payload[col] = group.value;
    }
  }

  // Strip undefined values
  const working: RawRow = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v !== undefined) working[k] = v;
  }

  const maxAttempts = Math.max(Object.keys(working).length + 6, 16);

  // Retry loop removing any unknown column reported by PostgREST/Postgres
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const { data, error } = await withTimeout(
        supabase.from(VEHICLE_DOCS_TABLE).insert([working]).select().single(),
        10000,
        `Creación de fila de vehículo en ${VEHICLE_DOCS_TABLE}`
      );
      if (!error && data) {
        return data as RawRow;
      }
      if (!error) return null;
      if (isTableNotFoundError(error)) {
        throw new Error(formatPostgrestError(VEHICLE_DOCS_TABLE, error));
      }
      if (isMissingColumnError(error)) {
        const missingCol = extractMissingColumnName(error);
        if (missingCol && missingCol in working) {
          const val = working[missingCol];
          // Fallback swap maps for common schema aliases
          const swapMap: Record<string, string[]> = {
            driver_uid: ['usuario_id', 'uid', 'user_id', 'conductor_id', 'owner_id'],
            usuario_id: ['driver_uid', 'uid', 'user_id', 'conductor_id', 'owner_id'],
            uid: ['driver_uid', 'usuario_id', 'user_id', 'conductor_id'],
            tecnomecanica_vencimiento: ['tecno_vencimiento', 'vencimiento_tecno', 'tecno_expiry'],
            tecno_vencimiento: ['tecnomecanica_vencimiento', 'vencimiento_tecno', 'tecno_expiry'],
            soat_vencimiento: ['vencimiento_soat', 'soat_expiry', 'fecha_vencimiento_soat'],
            licencia_vencimiento: ['vencimiento_licencia', 'license_expiry', 'fecha_vencimiento_licencia'],
            vehiculo_placa: ['plate', 'placa'],
            placa: ['plate', 'vehiculo_placa'],
            plate: ['placa', 'vehiculo_placa'],
            vehiculo_color: ['color', 'moto_color'],
            color: ['moto_color', 'vehiculo_color'],
            moto_color: ['color', 'vehiculo_color'],
            vehiculo_marca: ['marca', 'moto_brand'],
            marca: ['moto_brand', 'vehiculo_marca'],
            moto_brand: ['marca', 'vehiculo_marca'],
            vehiculo_modelo: ['modelo', 'moto_model'],
            modelo: ['moto_model', 'vehiculo_modelo'],
            moto_model: ['modelo', 'vehiculo_modelo'],
          };
          const fallbacks = swapMap[missingCol];
          delete working[missingCol];
          if (fallbacks) {
            const nextCol = fallbacks.find((c) => !(c in working));
            if (nextCol) {
              working[nextCol] =
                missingCol === 'driver_uid' || missingCol === 'usuario_id' || missingCol === 'uid'
                  ? nextCol === 'driver_uid' || nextCol === 'uid'
                    ? userUid
                    : user.id
                  : val;
            }
          }
          continue;
        }
      }
      throw new Error(formatPostgrestError(VEHICLE_DOCS_TABLE, error));
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error('Error desconocido al insertar en vehiculos_documentos.');
    }
  }
  throw new Error(
    `No se pudo crear la fila en "${VEHICLE_DOCS_TABLE}" después de ajustar columnas.`
  );
}

/**
 * Updates vehicle plate, brand, model, color, SOAT expiration, and Tecnomecanica expiration
 * in the vehicle header, persisting to BOTH usuarios and vehiculos_documentos
 * (inserting a new row linked with usuario_id if none existed yet).
 */
/**
 * Queries both usuarios and vehiculos_documentos directly from Supabase for a
 * single user so placa, marca, modelo, color, SOAT and Tecnomecánica dates
 * always reflect the latest non-null values persisted in either table.
 */
/**
 * Resolves the exact Supabase filter column/value for the `usuarios` table,
 * strictly preferring `.eq('uid', user.uid)` whenever the row has a `uid`.
 */
function resolveUsuarioFilter(
  userId: string,
  ref?: { idColumn: string; idValue: string; rawRow: RawRow },
  user?: MoxiUser
): { filterCol: string; filterVal: string; uid: string } {
  const uAny = user as any;
  const raw = ref?.rawRow || uAny?.raw_row || uAny?.raw_usuario || {};
  const rawUid =
    asString(raw.uid, '').trim() ||
    asString(uAny?.uid, '').trim() ||
    (userId && !userId.startsWith('storage_') && !userId.startsWith('empty_') && !userId.startsWith('usuarios_')
      ? userId
      : '');
  const targetUid = rawUid || userId;
  return { filterCol: 'uid', filterVal: targetUid, uid: targetUid };
}

async function fetchVehicleDocRowsForUser(
  userId: string,
  preferredFk?: string | null,
  uidValue?: string | null,
  extraMatch?: {
    allUserIds?: string[];
    email?: string | null;
    plate?: string | null;
  }
): Promise<Array<{ rowId: string; filterColumn: string; filterValue: string; rawRow: RawRow }>> {
  const supabase = getSupabaseClient();
  const fkCandidates = Array.from(
    new Set(
      [
        preferredFk,
        'driver_uid',
        'usuario_id',
        'user_id',
        'uid',
        'conductor_id',
        'owner_id',
        'driver_id',
        'propietario_id',
        'id_usuario',
        'id_conductor',
        'auth_id',
      ].filter((c): c is string => Boolean(c))
    )
  );
  const matchValues = Array.from(
    new Set(
      [uidValue, userId, ...(extraMatch?.allUserIds || [])]
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
    )
  );
  const matchValuesLower = new Set(matchValues.map((v) => v.toLowerCase()));
  const targetEmail = String(extraMatch?.email ?? '').trim().toLowerCase();
  const normalizePlate = (val: unknown): string =>
    asString(val, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
  const targetPlateKey = normalizePlate(extraMatch?.plate);
  const hasValidPlate = Boolean(targetPlateKey && targetPlateKey !== 'SINPLACA');

  const collected = new Map<
    string,
    { rowId: string; filterColumn: string; filterValue: string; rawRow: RawRow }
  >();
  const addRow = (rawRow: RawRow, idx: number, filterCol: string, filterVal: string) => {
    const rowId = getVehicleRowUniqueId(rawRow, idx);
    if (!collected.has(rowId)) {
      collected.set(rowId, {
        rowId,
        filterColumn: filterCol,
        filterValue: filterVal,
        rawRow,
      });
    }
  };

  // 1. Direct query against all owner ID columns
  for (const fkCol of fkCandidates) {
    for (const targetVal of matchValues) {
      try {
        const { data, error } = await withTimeout(
          supabase.from(VEHICLE_DOCS_TABLE).select('*').eq(fkCol, targetVal),
          8000,
          `Lectura de ${VEHICLE_DOCS_TABLE}`
        );
        if (error) {
          if (isTableNotFoundError(error)) return [];
          if (isMissingColumnError(error)) break;
          continue;
        }
        const rows = Array.isArray(data) ? (data as RawRow[]) : [];
        rows.forEach((rawRow, idx) => {
          if (String(rawRow[fkCol] ?? '').trim().toLowerCase() === targetVal.toLowerCase()) {
            addRow(rawRow, idx, fkCol, targetVal);
          }
        });
      } catch {
        continue;
      }
    }
  }
  if (collected.size > 0) return Array.from(collected.values());

  // 2. Email match (row.email === user.email)
  if (targetEmail) {
    const emailCols = ['email', 'correo', 'correo_electronico', 'user_email'];
    for (const eCol of emailCols) {
      try {
        const { data, error } = await withTimeout(
          supabase.from(VEHICLE_DOCS_TABLE).select('*').ilike(eCol, targetEmail),
          8000,
          `Lectura por correo de ${VEHICLE_DOCS_TABLE}`
        );
        if (error) {
          if (isTableNotFoundError(error)) return [];
          if (isMissingColumnError(error)) continue;
          continue;
        }
        const rows = Array.isArray(data) ? (data as RawRow[]) : [];
        rows.forEach((rawRow, idx) => {
          if (String(rawRow[eCol] ?? '').trim().toLowerCase() === targetEmail) {
            addRow(rawRow, idx, eCol, targetEmail);
          }
        });
        if (collected.size > 0) return Array.from(collected.values());
      } catch {
        continue;
      }
    }
  }

  // 3. Fallback full-scan match for case/dash-insensitive plate (TUL-63E vs TUL63E) or any ID/email mismatch
  try {
    const { data, error } = await withTimeout(
      supabase.from(VEHICLE_DOCS_TABLE).select('*').limit(500),
      8000,
      `Vinculación amplia de ${VEHICLE_DOCS_TABLE}`
    );
    if (!error && Array.isArray(data)) {
      const rows = data as RawRow[];
      rows.forEach((rawRow, idx) => {
        for (const fkCol of fkCandidates) {
          const val = String(rawRow[fkCol] ?? '').trim();
          if (val && matchValuesLower.has(val.toLowerCase())) {
            addRow(rawRow, idx, fkCol, val);
            return;
          }
        }
        const rawDocId = String(rawRow.id ?? '').trim();
        if (rawDocId && !/^\d{1,7}$/.test(rawDocId) && matchValuesLower.has(rawDocId.toLowerCase())) {
          addRow(rawRow, idx, 'id', rawDocId);
          return;
        }
        if (targetEmail) {
          const docEmail = asString(
            rawRow.email ?? rawRow.correo ?? rawRow.correo_electronico ?? rawRow.user_email,
            ''
          )
            .trim()
            .toLowerCase();
          if (docEmail && docEmail === targetEmail) {
            addRow(rawRow, idx, 'email', docEmail);
            return;
          }
        }
        if (hasValidPlate) {
          const docPlateKey = normalizePlate(extractPlateText(rawRow));
          if (docPlateKey && docPlateKey === targetPlateKey) {
            addRow(rawRow, idx, 'placa', extractPlateText(rawRow));
            return;
          }
        }
      });
    }
  } catch {
    // Ignore transient scan error
  }

  return Array.from(collected.values());
}

export async function fetchFreshUserVehicleData(
  user: MoxiUser
): Promise<{
  updatedUserPatch: Partial<MoxiUser>;
  rawUsuario: RawRow;
  docRows: RawRow[];
}> {
  const supabase = getSupabaseClient();
  const ref = userRefMap.get(user.id);
  const { filterCol: idCol, filterVal: idVal, uid: userUid } = resolveUsuarioFilter(
    user.id,
    ref,
    user
  );

  let freshUsuario: RawRow = { ...(ref?.rawRow || user.raw_usuario || {}) };
  try {
    const { data, error } = await withTimeout(
      supabase.from(USERS_TABLE).select('*').eq(idCol, idVal).maybeSingle(),
      8000,
      `Lectura fresca de ${USERS_TABLE}`
    );
    if (!error && data && typeof data === 'object') {
      freshUsuario = data as RawRow;
      if (ref) {
        ref.rawRow = freshUsuario;
      } else {
        userRefMap.set(user.id, {
          idColumn: idCol,
          idValue: idVal,
          rawRow: freshUsuario,
        });
      }
    }
  } catch {
    // Keep cached usuarios row on transient failure
  }

  const allUserIds = [
    user.id,
    userUid,
    asString(freshUsuario.uid, ''),
    asString(freshUsuario.id, ''),
    asString(freshUsuario.usuario_id, ''),
    asString(freshUsuario.user_id, ''),
    asString(freshUsuario.auth_id, ''),
    asString(freshUsuario.uuid, ''),
  ].filter(Boolean);
  const userEmail =
    asString(
      freshUsuario.email ?? freshUsuario.correo ?? freshUsuario.correo_electronico,
      ''
    ).trim() ||
    user.email ||
    '';
  const userPlate =
    extractPlateText(freshUsuario) ||
    (user.vehiculo_placa && user.vehiculo_placa.toLowerCase() !== 'sin placa'
      ? user.vehiculo_placa
      : '');

  const freshDocRefs = await fetchVehicleDocRowsForUser(
    user.id,
    user.vehiculo_doc_filter_column,
    userUid,
    { allUserIds, email: userEmail, plate: userPlate }
  );
  if (freshDocRefs.length > 0) {
    vehicleDocRefMap.set(user.id, freshDocRefs);
  }
  const effectiveDocRefs =
    freshDocRefs.length > 0 ? freshDocRefs : vehicleDocRefMap.get(user.id) || [];

  const uNorm = normalizeMoxiUser(freshUsuario, USERS_TABLE);
  const firstDocNorm = effectiveDocRefs[0]
    ? normalizeMoxiUser(effectiveDocRefs[0].rawRow, VEHICLE_DOCS_TABLE)
    : null;

  const pickNonEmptyPlate = (...vals: Array<string | undefined | null>): string => {
    for (const v of vals) {
      const t = (v || '').trim();
      if (t && t.toLowerCase() !== 'sin placa') return t;
    }
    return 'Sin placa';
  };

  const unifiedPlaca = pickNonEmptyPlate(
    firstDocNorm?.vehiculo_placa,
    uNorm.vehiculo_placa,
    user.vehiculo_placa
  );
  const unifiedMarca =
    firstDocNorm?.vehiculo_marca || uNorm.vehiculo_marca || user.vehiculo_marca || '';
  const unifiedModelo =
    firstDocNorm?.vehiculo_modelo || uNorm.vehiculo_modelo || user.vehiculo_modelo || '';
  const unifiedColor =
    firstDocNorm?.vehiculo_color || uNorm.vehiculo_color || user.vehiculo_color || '';
  const unifiedSoat =
    extractSoatExpiryDate(effectiveDocRefs[0]?.rawRow || {}) ||
    extractSoatExpiryDate(freshUsuario) ||
    effectiveDocRefs
      .map((d) => extractSoatExpiryDate(d.rawRow))
      .find((d): d is string => Boolean(d)) ||
    null;
  const unifiedTecno =
    extractTecnomecanicaExpiryDate(effectiveDocRefs[0]?.rawRow || {}) ||
    extractTecnomecanicaExpiryDate(freshUsuario) ||
    effectiveDocRefs
      .map((d) => extractTecnomecanicaExpiryDate(d.rawRow))
      .find((d): d is string => Boolean(d)) ||
    null;

  const existingVehicles = user.vehiculos_registrados || [];
  let nextVehicles: DriverVehicleRecord[] = [];

  if (effectiveDocRefs.length > 0) {
    nextVehicles = effectiveDocRefs.map((dRef) => {
      const docNorm = normalizeMoxiUser(dRef.rawRow, VEHICLE_DOCS_TABLE);
      const exactMatch = existingVehicles.find((v) => v.id === dRef.rowId);
      const syntheticMatch =
        exactMatch ||
        existingVehicles.find(
          (v) =>
            v.id.startsWith('usuarios_') ||
            v.id.startsWith('storage_')
        );
      const existingMatch = exactMatch || (effectiveDocRefs.length === 1 ? syntheticMatch : undefined);
      const cat = detectVehicleCategoryFromRow(
        dRef.rawRow,
        docNorm.vehiculo_placa || unifiedPlaca,
        [
          docNorm.placa_url,
          docNorm.tarjeta_propiedad_url,
          docNorm.soat_url,
          docNorm.vehiculo_url,
        ]
      );
      return {
        id: dRef.rowId,
        filterColumn: dRef.filterColumn,
        filterValue: dRef.filterValue,
        categoria: cat,
        tipoLabel: formatVehicleCategoryLabel(cat),
        placa: pickNonEmptyPlate(docNorm.vehiculo_placa, uNorm.vehiculo_placa, existingMatch?.placa),
        marca: docNorm.vehiculo_marca || uNorm.vehiculo_marca || existingMatch?.marca || '',
        modelo: docNorm.vehiculo_modelo || uNorm.vehiculo_modelo || existingMatch?.modelo || '',
        color: docNorm.vehiculo_color || uNorm.vehiculo_color || existingMatch?.color || '',
        anio: docNorm.vehiculo_anio || uNorm.vehiculo_anio || existingMatch?.anio || '',
        estado_verificacion: existingMatch?.estado_verificacion || docNorm.estado_verificacion,
        motivo_rechazo: existingMatch?.motivo_rechazo ?? docNorm.motivo_rechazo,
        placa_url: docNorm.placa_url || existingMatch?.placa_url || null,
        tarjeta_propiedad_url:
          docNorm.tarjeta_propiedad_url || existingMatch?.tarjeta_propiedad_url || null,
        soat_url: docNorm.soat_url || existingMatch?.soat_url || null,
        soat_vencimiento:
          extractSoatExpiryDate(dRef.rawRow) ||
          extractSoatExpiryDate(freshUsuario) ||
          null,
        tecnomecanica_vencimiento:
          extractTecnomecanicaExpiryDate(dRef.rawRow) ||
          extractTecnomecanicaExpiryDate(freshUsuario) ||
          null,
        licencia_url:
          docNorm.licencia_url || uNorm.licencia_url || existingMatch?.licencia_url || null,
        vehiculo_url: docNorm.vehiculo_url || existingMatch?.vehiculo_url || null,
        documentos: existingMatch?.documentos || docNorm.documentos_galeria || [],
        rawRow: dRef.rawRow,
      };
    });
  } else if (existingVehicles.length > 0) {
    nextVehicles = existingVehicles.map((v) => ({
      ...v,
      placa: pickNonEmptyPlate(uNorm.vehiculo_placa, v.placa),
      marca: uNorm.vehiculo_marca || v.marca || '',
      modelo: uNorm.vehiculo_modelo || v.modelo || '',
      color: uNorm.vehiculo_color || v.color || '',
      soat_vencimiento: extractSoatExpiryDate(freshUsuario) || null,
      tecnomecanica_vencimiento: extractTecnomecanicaExpiryDate(freshUsuario) || null,
      rawRow: freshUsuario,
    }));
  } else if (
    unifiedPlaca !== 'Sin placa' ||
    unifiedSoat ||
    unifiedTecno ||
    unifiedMarca ||
    unifiedModelo ||
    user.placa_url ||
    user.tarjeta_propiedad_url ||
    user.soat_url ||
    user.vehiculo_url
  ) {
    const fallbackCat = detectVehicleCategoryFromRow(freshUsuario, unifiedPlaca, [
      user.placa_url,
      user.tarjeta_propiedad_url,
      user.soat_url,
      user.vehiculo_url,
    ]);
    nextVehicles = [
      {
        id: `usuarios_${user.id}`,
        filterColumn: idCol,
        filterValue: idVal,
        categoria: fallbackCat,
        tipoLabel: formatVehicleCategoryLabel(fallbackCat),
        placa: unifiedPlaca,
        marca: unifiedMarca,
        modelo: unifiedModelo,
        color: unifiedColor,
        anio: uNorm.vehiculo_anio || user.vehiculo_anio || '',
        estado_verificacion: uNorm.estado_verificacion || user.estado_verificacion,
        motivo_rechazo: uNorm.motivo_rechazo ?? user.motivo_rechazo,
        placa_url: uNorm.placa_url || user.placa_url || null,
        tarjeta_propiedad_url:
          uNorm.tarjeta_propiedad_url || user.tarjeta_propiedad_url || null,
        soat_url: uNorm.soat_url || user.soat_url || null,
        soat_vencimiento: unifiedSoat,
        tecnomecanica_vencimiento: unifiedTecno,
        licencia_url: uNorm.licencia_url || user.licencia_url || null,
        vehiculo_url: uNorm.vehiculo_url || user.vehiculo_url || null,
        documentos: [],
        rawRow: freshUsuario,
      },
    ];
  }

  const nextPlacas = new Set<string>(user.placas_registradas || []);
  nextVehicles.forEach((v) => {
    if (v.placa && v.placa !== 'Sin placa') nextPlacas.add(v.placa);
  });

  const unifiedLicencia =
    extractLicenseExpiryDate(effectiveDocRefs[0]?.rawRow || {}) ||
    extractLicenseExpiryDate(freshUsuario) ||
    effectiveDocRefs
      .map((d) => extractLicenseExpiryDate(d.rawRow))
      .find((d): d is string => Boolean(d)) ||
    uNorm.licencia_vencimiento ||
    firstDocNorm?.licencia_vencimiento ||
    user.licencia_vencimiento ||
    null;

  return {
    rawUsuario: freshUsuario,
    docRows: effectiveDocRefs.map((d) => d.rawRow),
    updatedUserPatch: {
      vehiculo_placa: unifiedPlaca,
      vehiculo_marca: unifiedMarca,
      vehiculo_modelo: unifiedModelo,
      vehiculo_color: unifiedColor,
      soat_vencimiento: unifiedSoat,
      tecnomecanica_vencimiento: unifiedTecno,
      licencia_vencimiento: unifiedLicencia,
      has_vehiculo_doc: effectiveDocRefs.length > 0 || user.has_vehiculo_doc,
      ...(effectiveDocRefs.length > 0
        ? {
            vehiculo_doc_filter_column: effectiveDocRefs[0].filterColumn,
            vehiculo_doc_filter_value: effectiveDocRefs[0].filterValue,
            ...(user.rol === 'pasajero'
              ? { rol: 'conductor' as MoxiUser['rol'] }
              : {}),
          }
        : {}),
      raw_usuario: freshUsuario,
      raw_vehiculo_doc: effectiveDocRefs[0]?.rawRow || user.raw_vehiculo_doc || null,
      raw_vehiculo_docs: effectiveDocRefs.map((d) => d.rawRow),
      vehiculos_registrados: nextVehicles,
      placas_registradas: Array.from(nextPlacas),
    },
  };
}

function buildAllVehiclePatchForRow(
  rawRow: RawRow,
  fieldGroups: Array<{ candidates: string[]; value: unknown; fallbacks: string[] }>
): RawRow {
  const keys = Object.keys(rawRow);
  const patch: RawRow = pickAllExistingColumnPatch(rawRow, fieldGroups);

  // If a field had ZERO matching keys in the cached row, also attempt its canonical
  // column aliases so applyResilientRowUpdate persists whichever column exists in Supabase.
  for (const group of fieldGroups) {
    if (group.value === undefined) continue;
    const alreadyMatched = group.candidates.some((c) => keys.includes(c));
    if (!alreadyMatched) {
      for (const fb of group.fallbacks) {
        patch[fb] = group.value;
      }
    }
  }
  return patch;
}

export async function updateVehicleHeaderDetails(
  user: MoxiUser,
  vehicleRowId: string | undefined,
  details: {
    placa?: string;
    marca?: string;
    modelo?: string;
    color?: string;
    soat_vencimiento?: string | null;
    tecnomecanica_vencimiento?: string | null;
    licencia_vencimiento?: string | null;
    categoria?: VehicleCategory;
  }
): Promise<{
  updatedTables: string[];
  persisted: boolean;
  createdVehicleRow?: DriverVehicleRecord;
  updatedUserPatch: Partial<MoxiUser>;
}> {
  const cleanPlaca =
    details.placa !== undefined ? details.placa.trim().toUpperCase() : undefined;
  const cleanMarca =
    details.marca !== undefined ? details.marca.trim() : undefined;
  const cleanModelo =
    details.modelo !== undefined ? details.modelo.trim() : undefined;
  const cleanColor =
    details.color !== undefined ? details.color.trim() : undefined;
  const cleanSoat: string | null | undefined =
    details.soat_vencimiento !== undefined
      ? details.soat_vencimiento && String(details.soat_vencimiento).trim() !== ''
        ? normalizeDateInputValue(details.soat_vencimiento)
        : null
      : undefined;
  const cleanTecno: string | null | undefined =
    details.tecnomecanica_vencimiento !== undefined
      ? details.tecnomecanica_vencimiento &&
        String(details.tecnomecanica_vencimiento).trim() !== ''
        ? normalizeDateInputValue(details.tecnomecanica_vencimiento)
        : null
      : undefined;
  const cleanLicencia: string | null | undefined =
    details.licencia_vencimiento !== undefined
      ? details.licencia_vencimiento &&
        String(details.licencia_vencimiento).trim() !== ''
        ? normalizeDateInputValue(details.licencia_vencimiento)
        : null
      : undefined;

  const ref = userRefMap.get(user.id);
  const { filterCol: idCol, filterVal: idVal, uid: userUid } = resolveUsuarioFilter(
    user.id,
    ref,
    user
  );
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  let allDocRefs = vehicleDocRefMap.get(user.id) || [];

  const isSyntheticId =
    !vehicleRowId ||
    vehicleRowId.startsWith('usuarios_') ||
    vehicleRowId.startsWith('storage_') ||
    vehicleRowId.startsWith('empty_') ||
    vehicleRowId.startsWith('temp_');
  const existingTargetVehicleForScope = (user.vehiculos_registrados || []).find(
    (v) => v.id === vehicleRowId
  );
  const targetCategoria: VehicleCategory =
    details.categoria || existingTargetVehicleForScope?.categoria || 'moto';

  // If cache has no rows for this user, verify directly in Supabase before inserting
  if (allDocRefs.length === 0) {
    const allUserIds = [
      user.id,
      userUid,
      asString(rawUsuario.uid, ''),
      asString(rawUsuario.id, ''),
      asString(rawUsuario.usuario_id, ''),
      asString(rawUsuario.user_id, ''),
      asString(rawUsuario.auth_id, ''),
      asString(rawUsuario.uuid, ''),
    ].filter(Boolean);
    const liveDocRefs = await fetchVehicleDocRowsForUser(
      user.id,
      user.vehiculo_doc_filter_column,
      userUid,
      {
        allUserIds,
        email:
          asString(
            rawUsuario.email ?? rawUsuario.correo ?? rawUsuario.correo_electronico,
            ''
          ).trim() || user.email,
        plate: cleanPlaca || extractPlateText(rawUsuario) || user.vehiculo_placa,
      }
    );
    if (liveDocRefs.length > 0) {
      allDocRefs = liveDocRefs;
      vehicleDocRefMap.set(user.id, liveDocRefs);
    }
  }

  let scopedDocRefs = !isSyntheticId
    ? allDocRefs.filter((r) => r.rowId === vehicleRowId)
    : allDocRefs.filter(
        (r) => detectVehicleCategoryFromRow(r.rawRow) === targetCategoria
      );
  if (scopedDocRefs.length === 0 && allDocRefs.length === 1) {
    scopedDocRefs = [allDocRefs[0]];
  }

  const updatedTables: string[] = [];
  let persisted = false;

  // Separate explicit field groups for vehiculos_documentos vs usuarios to write every exact column
  const docFieldGroups: Array<{
    candidates: string[];
    value: unknown;
    fallbacks: string[];
  }> = [];
  const userFieldGroups: Array<{
    candidates: string[];
    value: unknown;
    fallbacks: string[];
  }> = [];

  if (cleanPlaca !== undefined) {
    docFieldGroups.push({
      candidates: [
        'plate',
        'placa',
        'vehiculo_placa',
        'placa_vehiculo',
        'numero_placa',
        'license_plate',
      ],
      value: cleanPlaca,
      fallbacks: ['plate', 'placa'],
    });
    userFieldGroups.push({
      candidates: [
        'active_plate',
        'placa',
        'plate',
        'vehiculo_placa',
        'placa_vehiculo',
        'numero_placa',
        'license_plate',
      ],
      value: cleanPlaca,
      fallbacks: ['active_plate', 'placa'],
    });
  }
  if (cleanMarca !== undefined) {
    docFieldGroups.push({
      candidates: [
        'marca',
        'moto_brand',
        'vehiculo_marca',
        'marca_vehiculo',
        'vehicle_make',
        'brand',
        'make',
      ],
      value: cleanMarca,
      fallbacks: ['marca', 'moto_brand'],
    });
    userFieldGroups.push({
      candidates: [
        'marca',
        'vehiculo_marca',
        'marca_vehiculo',
        'vehicle_make',
        'brand',
        'make',
      ],
      value: cleanMarca,
      fallbacks: ['marca'],
    });
  }
  if (cleanModelo !== undefined) {
    docFieldGroups.push({
      candidates: [
        'modelo',
        'moto_model',
        'vehiculo_modelo',
        'modelo_vehiculo',
        'vehicle_model',
        'model',
        'linea',
      ],
      value: cleanModelo,
      fallbacks: ['modelo', 'moto_model'],
    });
    userFieldGroups.push({
      candidates: [
        'modelo',
        'vehiculo_modelo',
        'modelo_vehiculo',
        'vehicle_model',
        'model',
        'linea',
      ],
      value: cleanModelo,
      fallbacks: ['modelo'],
    });
  }
  if (cleanColor !== undefined) {
    docFieldGroups.push({
      candidates: [
        'color',
        'moto_color',
        'vehiculo_color',
        'color_vehiculo',
        'vehicle_color',
      ],
      value: cleanColor,
      fallbacks: ['color', 'moto_color'],
    });
    userFieldGroups.push({
      candidates: ['color', 'vehiculo_color', 'color_vehiculo', 'vehicle_color'],
      value: cleanColor,
      fallbacks: ['color'],
    });
  }
  if (cleanSoat !== undefined) {
    docFieldGroups.push({
      candidates: SOAT_EXPIRY_COLUMN_CANDIDATES,
      value: cleanSoat,
      fallbacks: ['soat_vencimiento'],
    });
    userFieldGroups.push({
      candidates: SOAT_EXPIRY_COLUMN_CANDIDATES,
      value: cleanSoat,
      fallbacks: ['soat_vencimiento'],
    });
  }
  if (cleanTecno !== undefined) {
    docFieldGroups.push({
      candidates: TECNOMECANICA_EXPIRY_COLUMN_CANDIDATES,
      value: cleanTecno,
      fallbacks: ['tecno_vencimiento', 'tecnomecanica_vencimiento'],
    });
    userFieldGroups.push({
      candidates: TECNOMECANICA_EXPIRY_COLUMN_CANDIDATES,
      value: cleanTecno,
      fallbacks: ['tecno_vencimiento', 'tecnomecanica_vencimiento'],
    });
  }
  if (cleanLicencia !== undefined) {
    docFieldGroups.push({
      candidates: LICENSE_EXPIRY_COLUMN_CANDIDATES,
      value: cleanLicencia,
      fallbacks: ['licencia_vencimiento'],
    });
    userFieldGroups.push({
      candidates: LICENSE_EXPIRY_COLUMN_CANDIDATES,
      value: cleanLicencia,
      fallbacks: ['licencia_vencimiento'],
    });
  }

  let createdRawRow: RawRow | null = null;
  let createdRowId: string | null = null;

  // 1. Update existing vehiculos_documentos row(s), or INSERT a new one linked to uid/usuario_id
  if (scopedDocRefs.length > 0) {
    for (const docRef of scopedDocRefs) {
      const docPatch: RawRow = {
        ...buildAllVehiclePatchForRow(docRef.rawRow, docFieldGroups),
        ...(cleanPlaca !== undefined ? { plate: cleanPlaca, placa: cleanPlaca } : {}),
        ...(cleanMarca !== undefined ? { marca: cleanMarca, moto_brand: cleanMarca } : {}),
        ...(cleanModelo !== undefined ? { modelo: cleanModelo, moto_model: cleanModelo } : {}),
        ...(cleanColor !== undefined ? { color: cleanColor, moto_color: cleanColor } : {}),
        ...(cleanSoat !== undefined ? { soat_vencimiento: cleanSoat } : {}),
        ...(cleanTecno !== undefined ? { tecno_vencimiento: cleanTecno } : {}),
        ...(cleanLicencia !== undefined ? { licencia_vencimiento: cleanLicencia } : {}),
      };
      if (Object.keys(docPatch).length > 0) {
        const rowIdCol =
          docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
            ? 'id'
            : docRef.filterColumn;
        const rowIdVal =
          rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
        const res = await applyResilientRowUpdate(
          VEHICLE_DOCS_TABLE,
          rowIdCol,
          rowIdVal,
          docPatch,
          `Actualización de datos de vehículo en ${VEHICLE_DOCS_TABLE}`
        );
        if (res.ok) {
          Object.assign(docRef.rawRow, res.appliedPatch);
          if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
            updatedTables.push(VEHICLE_DOCS_TABLE);
          }
          persisted = true;
        }
      }
    }
  } else {
    createdRawRow = await insertVehicleDocRowResilient(
      user,
      docFieldGroups,
      targetCategoria
    );
    if (createdRawRow) {
      const fkCol =
        [
          'driver_uid',
          'usuario_id',
          'uid',
          'user_id',
          'conductor_id',
          'owner_id',
          'propietario_id',
          'driver_id',
        ].find(
          (c) =>
            createdRawRow &&
            createdRawRow[c] !== undefined &&
            createdRawRow[c] !== null
        ) || 'driver_uid';
      createdRowId = getVehicleRowUniqueId(createdRawRow, allDocRefs.length);
      const nextRefs = [
        ...allDocRefs,
        {
          rowId: createdRowId,
          filterColumn: fkCol,
          filterValue: fkCol === 'driver_uid' || fkCol === 'uid' ? userUid : user.id,
          rawRow: createdRawRow,
        },
      ];
      vehicleDocRefMap.set(user.id, nextRefs);
      if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
        updatedTables.push(VEHICLE_DOCS_TABLE);
      }
      persisted = true;
    }
  }

  // 2. Always persist active_plate, placa, marca, modelo, color, soat_vencimiento, tecno_vencimiento, licencia_vencimiento and es_conductor: true in usuarios (filtered by uid)
  const userPatch: RawRow = {
    ...buildAllVehiclePatchForRow(rawUsuario, userFieldGroups),
    ...(cleanPlaca !== undefined ? { active_plate: cleanPlaca, placa: cleanPlaca } : {}),
    ...(cleanMarca !== undefined ? { marca: cleanMarca } : {}),
    ...(cleanModelo !== undefined ? { modelo: cleanModelo } : {}),
    ...(cleanColor !== undefined ? { color: cleanColor } : {}),
    ...(cleanSoat !== undefined ? { soat_vencimiento: cleanSoat } : {}),
    ...(cleanTecno !== undefined ? { tecno_vencimiento: cleanTecno } : {}),
    ...(cleanLicencia !== undefined ? { licencia_vencimiento: cleanLicencia } : {}),
    es_conductor: true,
  };
  let appliedUserPatch: RawRow = {};
  if (Object.keys(userPatch).length > 0) {
    const res = await applyResilientRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      userPatch,
      `Actualización de datos de vehículo en ${USERS_TABLE}`
    );
    if (res.ok) {
      appliedUserPatch = res.appliedPatch;
      if (ref?.rawRow) Object.assign(ref.rawRow, res.appliedPatch);
      if (!updatedTables.includes(USERS_TABLE)) updatedTables.push(USERS_TABLE);
      persisted = true;
    }
  }

  // 3. Re-read both tables immediately from Supabase so the UI verifies what was persisted
  const fresh = await fetchFreshUserVehicleData({
    ...user,
    raw_usuario: { ...rawUsuario, ...appliedUserPatch },
  });

  const nextVehicles = fresh.updatedUserPatch.vehiculos_registrados || user.vehiculos_registrados || [];
  const createdVehicleRecord = createdRowId
    ? nextVehicles.find((v) => v.id === createdRowId)
    : undefined;

  return {
    updatedTables,
    persisted,
    createdVehicleRow: createdVehicleRecord,
    updatedUserPatch: fresh.updatedUserPatch,
  };
}

/**
 * Enables/approves or disables a single modality independently:
 * 'pasajero' | 'moto' | 'carro' | 'taxi'
 */
export async function toggleUserModalityStatus(
  user: MoxiUser,
  modality: ModalityKey,
  enabled: boolean
): Promise<{
  updatedTables: string[];
  updatedUserPatch: Partial<MoxiUser>;
}> {
  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const allDocRefs = vehicleDocRefMap.get(user.id) || [];
  const updatedTables: string[] = [];

  if (modality === 'pasajero') {
    const nextStatus: VerificationStatus = enabled
      ? 'aprobado'
      : 'pendiente_sin_permiso';
    const userGroups: Array<{ candidates: string[]; value: unknown }> = [
      {
        candidates: [
          'pasajero_habilitado',
          'pasajero_aprobado',
          'passenger_approved',
          'aprobado',
          'verificado',
          'verified',
          'habilitado_operar',
        ],
        value: enabled,
      },
      {
        candidates: [
          'estado_verificacion',
          'verification_status',
          'estado_aprobacion',
          'estado',
          'status',
        ],
        value: nextStatus,
      },
    ];
    const patch = pickExistingColumnPatch(rawUsuario, userGroups);
    if (Object.keys(patch).length > 0) {
      const ok = await applySafeRowUpdate(
        USERS_TABLE,
        idCol,
        idVal,
        rawUsuario,
        userGroups,
        patch,
        `Actualización modalidad Pasajero en ${USERS_TABLE}`
      );
      if (ok) {
        Object.assign(rawUsuario, patch);
        updatedTables.push(USERS_TABLE);
      }
    }
    return {
      updatedTables,
      updatedUserPatch: {
        pasajero_habilitado: enabled,
        ...( (user.vehiculos_registrados || []).length === 0
          ? { estado_verificacion: nextStatus }
          : {} ),
        raw_usuario: { ...rawUsuario },
      },
    };
  }

  // Vehicle modality: 'moto' | 'carro' | 'taxi'
  const nextVehicleStatus: VerificationStatus = enabled ? 'aprobado' : 'rechazado';
  const matchingVehicles = (user.vehiculos_registrados || []).filter(
    (v) => v.categoria === modality
  );
  const matchingRowIds = new Set(matchingVehicles.map((v) => v.id));
  const matchingDocRefs = allDocRefs.filter((r) => matchingRowIds.has(r.rowId));

  const docGroups: Array<{ candidates: string[]; value: unknown }> = [
    {
      candidates: [
        'verification_status',
        'estado_verificacion',
        'estado_aprobacion',
        'estado_documentos',
        'estado',
        'status',
      ],
      value: enabled ? 'APROBADO' : 'RECHAZADO',
    },
    {
      candidates: ['aprobado', 'verificado', 'verified', 'habilitado', 'activo', 'is_approved'],
      value: enabled,
    },
    {
      candidates: ['motivo_rechazo', 'rejection_reason'],
      value: enabled ? '' : 'Modalidad deshabilitada por administración',
    },
  ];

  for (const docRef of matchingDocRefs) {
    const patch = pickAllExistingColumnPatch(docRef.rawRow, docGroups);
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    const ok = await applySafeRowUpdate(
      VEHICLE_DOCS_TABLE,
      rowIdCol,
      rowIdVal,
      docRef.rawRow,
      docGroups,
      Object.keys(patch).length > 0
        ? patch
        : { verification_status: enabled ? 'APROBADO' : 'RECHAZADO' },
      `Actualización modalidad ${modality} en ${VEHICLE_DOCS_TABLE}`
    );
    if (ok) {
      Object.assign(docRef.rawRow, patch);
      if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
        updatedTables.push(VEHICLE_DOCS_TABLE);
      }
    }
  }

  let nextVehicles = (user.vehiculos_registrados || []).map((v) =>
    v.categoria === modality
      ? {
          ...v,
          estado_verificacion: nextVehicleStatus,
          motivo_rechazo: enabled ? null : 'Modalidad deshabilitada por administración',
        }
      : v
  );

  // If enabling a category with no row in vehiculos_documentos yet, try inserting or creating local record
  if (matchingVehicles.length === 0 && enabled) {
    const supabase = getSupabaseClient();
    const fkCol = user.vehiculo_doc_filter_column || 'usuario_id';
    const seedPlaca = user.vehiculo_placa && user.vehiculo_placa !== 'Sin placa' ? user.vehiculo_placa : '';
    let createdRow: RawRow = {
      [fkCol]: user.id,
      tipo_vehiculo: modality,
      estado_verificacion: 'aprobado',
      ...(seedPlaca ? { placa: seedPlaca } : {}),
      ...(user.vehiculo_marca ? { marca: user.vehiculo_marca } : {}),
      ...(user.vehiculo_modelo ? { modelo: user.vehiculo_modelo } : {}),
      ...(user.vehiculo_color ? { color: user.vehiculo_color } : {}),
      ...(user.soat_vencimiento ? { soat_vencimiento: user.soat_vencimiento } : {}),
      ...(user.tecnomecanica_vencimiento ? { tecnomecanica_vencimiento: user.tecnomecanica_vencimiento } : {}),
    };
    try {
      const { data, error } = await withTimeout(
        supabase
          .from(VEHICLE_DOCS_TABLE)
          .insert([createdRow])
          .select()
          .single(),
        8000,
        `Habilitación de modalidad ${modality} en ${VEHICLE_DOCS_TABLE}`
      );
      if (!error && data) {
        createdRow = data as RawRow;
        if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
          updatedTables.push(VEHICLE_DOCS_TABLE);
        }
      }
    } catch {
      // Ignore schema/RLS insert restrictions gracefully and keep local record
    }

    const rowId = getVehicleRowUniqueId(createdRow, nextVehicles.length);
    nextVehicles = [
      ...nextVehicles,
      {
        id: rowId,
        filterColumn: fkCol,
        filterValue: user.id,
        categoria: modality,
        tipoLabel: formatVehicleCategoryLabel(modality),
        placa: seedPlaca || 'Sin placa',
        marca: user.vehiculo_marca || '',
        modelo: user.vehiculo_modelo || '',
        color: user.vehiculo_color || '',
        anio: user.vehiculo_anio || '',
        estado_verificacion: 'aprobado',
        motivo_rechazo: null,
        placa_url: user.placa_url || null,
        tarjeta_propiedad_url: user.tarjeta_propiedad_url || null,
        soat_url: user.soat_url || null,
        soat_vencimiento: user.soat_vencimiento || null,
        tecnomecanica_vencimiento: user.tecnomecanica_vencimiento || null,
        licencia_url: user.licencia_url,
        vehiculo_url: user.vehiculo_url || null,
        documentos: [],
        rawRow: createdRow,
      },
    ];
  }

  return {
    updatedTables,
    updatedUserPatch: {
      has_vehiculo_doc: nextVehicles.length > 0 || user.has_vehiculo_doc,
      vehiculos_registrados: nextVehicles,
      raw_vehiculo_docs: nextVehicles.map((v) => v.rawRow),
    },
  };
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

export async function setUserVerificationStatus(
  userId: string,
  status: VerificationStatus,
  options?: { reason?: string | null; user?: MoxiUser; enableDriver?: boolean }
): Promise<{
  updatedTables: string[];
  patch: Partial<MoxiUser>;
}> {
  const ref = userRefMap.get(userId);
  const { filterCol: idCol, filterVal: idVal } = resolveUsuarioFilter(
    userId,
    ref,
    options?.user
  );
  const rawRow = ref?.rawRow || options?.user?.raw_usuario || {};
  let docRefs = vehicleDocRefMap.get(userId) || [];
  if (docRefs.length === 0) {
    const freshDocRefs = await fetchVehicleDocRowsForUser(
      userId,
      options?.user?.vehiculo_doc_filter_column,
      idVal,
      {
        allUserIds: [
          userId,
          idVal,
          asString(rawRow.uid, ''),
          asString(rawRow.id, ''),
          asString(rawRow.user_id, ''),
          asString(rawRow.usuario_id, ''),
          asString(rawRow.driver_uid, ''),
        ],
        email: options?.user?.email,
        plate: options?.user?.vehiculo_placa,
      }
    );
    if (freshDocRefs.length > 0) {
      docRefs = freshDocRefs;
      vehicleDocRefMap.set(userId, freshDocRefs);
    }
  }
  const updatedTables: string[] = [];

  const isApproved = status === 'aprobado';
  const isRejected = status === 'rechazado';
  const isWithPermission = status === 'pendiente_con_permiso';
  const isWithoutPermission = status === 'pendiente_sin_permiso';
  const canWork = isApproved || isWithPermission;

  const shouldEnableDriver =
    options?.enableDriver ??
    (isWithPermission
      ? true
      : isApproved
      ? Boolean(
          !options?.user ||
            options.user.rol !== 'pasajero' ||
            options.user.has_vehiculo_doc ||
            docRefs.length > 0 ||
            (options.user.vehiculos_registrados &&
              options.user.vehiculos_registrados.length > 0) ||
            (options.user.vehiculo_placa &&
              options.user.vehiculo_placa.trim().toLowerCase() !== 'sin placa') ||
            Boolean(extractPlateText(rawRow)) ||
            isTruthyFlag(rawRow.es_conductor)
        )
      : false);

  const exactAccountStatus = isApproved
    ? 'APROBADO'
    : isWithPermission
    ? 'PENDIENTE_CON_PERMISO'
    : isWithoutPermission
    ? 'PENDIENTE_SIN_PERMISO'
    : isRejected
    ? 'RECHAZADO'
    : status.toUpperCase();

  const exactEstadoDocumentos = exactAccountStatus;

  const exactVerificationStatus = isApproved
    ? 'VERIFICADO'
    : isWithPermission
    ? 'PENDIENTE_CON_PERMISO'
    : isWithoutPermission
    ? 'PENDIENTE_SIN_PERMISO'
    : isRejected
    ? 'RECHAZADO'
    : status.toUpperCase();

  const buildGroupsForRow = (
    forTable: 'usuarios' | 'vehiculos_documentos' = 'usuarios'
  ): Array<{ candidates: string[]; value: unknown }> => {
    const verificationStatusVal =
      forTable === 'vehiculos_documentos' && isApproved
        ? 'APROBADO'
        : exactVerificationStatus;
    const groups: Array<{ candidates: string[]; value: unknown }> = [
      {
        candidates: ['account_status'],
        value: exactAccountStatus,
      },
      {
        candidates: ['estado_documentos', 'document_status', 'estado_docs'],
        value: exactEstadoDocumentos,
      },
      {
        candidates: [
          'verification_status',
          'estado_verificacion',
          'estado_aprobacion',
          'approval_status',
          'estado',
          'status',
        ],
        value: verificationStatusVal,
      },
      {
        candidates: [
          'verificado',
          'verified',
          'aprobado',
          'is_approved',
          'documentos_aprobados',
        ],
        value: isApproved,
      },
      {
        candidates: [
          'permiso_trabajar',
          'puede_operar',
          'habilitado_operar',
          'con_permiso',
          'can_work',
          'operando_provisional',
        ],
        value: canWork,
      },
      {
        candidates: [
          'motivo_rechazo',
          'rejection_reason',
          'razon_rechazo',
          'observaciones',
        ],
        value: isRejected
          ? (options?.reason || '').trim() || 'Rechazado por administración'
          : '',
      },
    ];

    if (isApproved || isWithPermission) {
      groups.push({
        candidates: ['bloqueado', 'is_blocked', 'blocked', 'suspendido'],
        value: false,
      });
    } else if (isWithoutPermission || isRejected) {
      groups.push({
        candidates: ['disponible', 'en_linea', 'online', 'is_online'],
        value: false,
      });
    }

    return groups;
  };

  const reasonValue = isRejected
    ? (options?.reason || '').trim() || 'Rechazado por administración'
    : '';

  const userGroups = buildGroupsForRow('usuarios');
  const userPatch: RawRow = {
    ...pickAllExistingColumnPatch(rawRow, userGroups),
    ...(isApproved ? buildFullApprovalPhotoPatch(rawRow) : {}),
    account_status: exactAccountStatus,
    estado_documentos: exactEstadoDocumentos,
    estado_verificacion: exactVerificationStatus,
    rejection_reason: reasonValue,
    ...(isApproved || isWithPermission
      ? {
          documentos_rechazados: [],
          foto_en_revision: false,
        }
      : {}),
    ...(isApproved || isWithPermission ? { es_conductor: true } : {}),
  };
  if (Object.keys(userPatch).length > 0 || docRefs.length === 0) {
    const res = await applyResilientRowUpdate(
      USERS_TABLE,
      idCol,
      idVal,
      userPatch,
      `Actualización de estado (${status}) en ${USERS_TABLE}`
    );
    if (res.ok) {
      updatedTables.push(USERS_TABLE);
      if (ref?.rawRow) Object.assign(ref.rawRow, res.appliedPatch);
    }
  }

  const docVerificationStatus = isApproved ? 'APROBADO' : exactVerificationStatus;
  for (const docRef of docRefs) {
    const docGroups = buildGroupsForRow('vehiculos_documentos');
    const docPatch: RawRow = {
      ...pickAllExistingColumnPatch(docRef.rawRow, docGroups),
      ...(isApproved ? buildFullApprovalPhotoPatch(docRef.rawRow) : {}),
      verification_status: docVerificationStatus,
      estado_verificacion: docVerificationStatus,
      account_status: exactAccountStatus,
      rejection_reason: reasonValue,
      ...(isApproved
        ? {
            documentos_rechazados: [],
            foto_en_revision: false,
          }
        : {}),
    };
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    const res = await applyResilientRowUpdate(
      VEHICLE_DOCS_TABLE,
      rowIdCol,
      rowIdVal,
      Object.keys(docPatch).length > 0
        ? docPatch
        : {
            verification_status: docVerificationStatus,
            account_status: exactAccountStatus,
            estado_verificacion: docVerificationStatus,
            motivo_rechazo: reasonValue,
            rejection_reason: reasonValue,
            ...(isApproved
              ? {
                  documentos_rechazados: [],
                  foto_en_revision: false,
                }
              : {}),
          },
      `Actualización de estado (${status}) en ${VEHICLE_DOCS_TABLE}`
    );
    if (res.ok) {
      if (!updatedTables.includes(VEHICLE_DOCS_TABLE)) {
        updatedTables.push(VEHICLE_DOCS_TABLE);
      }
      Object.assign(docRef.rawRow, res.appliedPatch);
    }
  }

  const nextGalleryPatch =
    isApproved && options?.user?.documentos_galeria
      ? {
          documentos_galeria: options.user.documentos_galeria.map((doc) => ({
            ...doc,
            estado: 'aprobado' as DocumentPhotoStatus,
            motivo_rechazo: null,
          })),
        }
      : {};

  const nextVehiclesPatch =
    isApproved && options?.user?.vehiculos_registrados
      ? {
          vehiculos_registrados: options.user.vehiculos_registrados.map((v) => ({
            ...v,
            estado_verificacion: 'aprobado' as VerificationStatus,
            motivo_rechazo: null,
            documentos: v.documentos.map((d) => ({
              ...d,
              estado: 'aprobado' as DocumentPhotoStatus,
              motivo_rechazo: null,
            })),
          })),
        }
      : {};

  return {
    updatedTables,
    patch: {
      estado_verificacion: status,
      motivo_rechazo: reasonValue,
      ...nextGalleryPatch,
      ...nextVehiclesPatch,
      ...(ref?.rawRow ? { raw_usuario: { ...ref.rawRow } } : {}),
      ...(docRefs.length > 0
        ? {
            raw_vehiculo_doc: { ...docRefs[0].rawRow },
            raw_vehiculo_docs: docRefs.map((d) => ({ ...d.rawRow })),
          }
        : {}),
      ...(isApproved || isWithPermission ? { bloqueado: false } : {}),
      ...(isWithoutPermission || isRejected ? { disponible: false } : {}),
    },
  };
}

export async function deleteUserCompletely(user: MoxiUser): Promise<{
  deletedTables: string[];
}> {
  if (isProtectedSuperAdminAccount(user)) {
    throw new Error(
      'Cuenta Principal Blindada (SUPER_ADMIN): esta cuenta no puede ser eliminada.'
    );
  }
  const supabase = getSupabaseClient();
  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const docRefs = vehicleDocRefMap.get(user.id) || [];
  const deletedTables: string[] = [];

  // Delete all linked vehiculos_documentos rows first
  for (const docRef of docRefs) {
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    if (!rowIdVal) continue;

    const { error } = await withTimeout(
      supabase.from(VEHICLE_DOCS_TABLE).delete().eq(rowIdCol, rowIdVal),
      10000,
      `Eliminación de registro en ${VEHICLE_DOCS_TABLE}`
    );
    if (error && !isTableNotFoundError(error)) {
      throw new Error(formatPostgrestError(VEHICLE_DOCS_TABLE, error));
    }
    if (!deletedTables.includes(VEHICLE_DOCS_TABLE)) {
      deletedTables.push(VEHICLE_DOCS_TABLE);
    }
  }

  // Delete main record in usuarios
  const { error: userError } = await withTimeout(
    supabase.from(USERS_TABLE).delete().eq(idCol, idVal),
    10000,
    `Eliminación de usuario en ${USERS_TABLE}`
  );
  if (userError) {
    throw new Error(formatPostgrestError(USERS_TABLE, userError));
  }
  deletedTables.push(USERS_TABLE);

  userRefMap.delete(user.id);
  vehicleDocRefMap.delete(user.id);

  return { deletedTables };
}

const PLATE_COLUMN_WRITE_CANDIDATES = [
  'plate_photo_path',
  'placa_path',
  'foto_placa_path',
  'placa_en_vivo_path',
  'foto_placa_en_vivo_path',
  'plate_path',
  'placa_en_vivo_url',
  'foto_placa_en_vivo',
  'placa_url',
  'foto_placa_url',
  'foto_placa',
  'imagen_placa',
  'plate_photo_url',
  'plate_url',
];

const VEHICLE_COLUMN_WRITE_CANDIDATES = [
  'vehiculo_path',
  'foto_vehiculo_path',
  'moto_path',
  'foto_moto_path',
  'vehiculo_url',
  'foto_vehiculo',
  'foto_moto',
  'vehicle_photo_url',
];

function collectUserStorageFolders(user: MoxiUser): string[] {
  // STRICT ISOLATION: only ever inspect the exact user's own folder in kyc-documentos/{user.id}
  const cleanId = (user.id || '').trim().replace(/^\/+|\/+$/g, '');
  if (!cleanId || cleanId.includes(' ')) return [];
  return [cleanId];
}

export interface CanonicalKycFileSpec {
  filename: string;
  stem: string;
  slotKey: KycDocumentSlotKey;
  category: DocumentPhotoCategory;
  label: string;
  subtitle: string;
}

export const CANONICAL_KYC_STORAGE_FILES: CanonicalKycFileSpec[] = [
  {
    filename: 'profile_live.jpg',
    stem: 'profile_live',
    slotKey: 'avatar',
    category: 'perfil',
    label: 'Foto de perfil en vivo',
    subtitle: 'Imagen principal de la cuenta',
  },
  {
    filename: 'cedula_front.jpg',
    stem: 'cedula_front',
    slotKey: 'cedula_frente',
    category: 'identidad',
    label: 'Cédula (Frente)',
    subtitle: 'Anverso del documento de identidad',
  },
  {
    filename: 'cedula_back.jpg',
    stem: 'cedula_back',
    slotKey: 'cedula_reverso',
    category: 'identidad',
    label: 'Cédula (Reverso)',
    subtitle: 'Reverso y código de barras legible',
  },
  {
    filename: 'selfie_with_id.jpg',
    stem: 'selfie_with_id',
    slotKey: 'selfie',
    category: 'perfil',
    label: 'Selfie sosteniendo cédula',
    subtitle: 'Rostro sosteniendo documento de identidad',
  },
  {
    filename: 'selfie_cedula.jpg',
    stem: 'selfie_cedula',
    slotKey: 'selfie',
    category: 'perfil',
    label: 'Selfie sosteniendo cédula',
    subtitle: 'Rostro sosteniendo documento de identidad',
  },
  {
    filename: 'selfie.jpg',
    stem: 'selfie',
    slotKey: 'selfie',
    category: 'perfil',
    label: 'Selfie sosteniendo cédula',
    subtitle: 'Rostro sosteniendo documento de identidad',
  },
  {
    filename: 'vehicle_photo.jpg',
    stem: 'vehicle_photo',
    slotKey: 'vehiculo',
    category: 'vehiculo',
    label: 'Foto del vehículo / moto',
    subtitle: 'Fotografía completa del vehículo',
  },
  {
    filename: 'vehiculo.jpg',
    stem: 'vehiculo',
    slotKey: 'vehiculo',
    category: 'vehiculo',
    label: 'Foto del vehículo / moto',
    subtitle: 'Fotografía completa del vehículo',
  },
  {
    filename: 'driver_license.jpg',
    stem: 'driver_license',
    slotKey: 'licencia_frente',
    category: 'licencia',
    label: 'Licencia de conducción (Pase)',
    subtitle: 'Vigencia, categoría y número del pase',
  },
  {
    filename: 'property_card.jpg',
    stem: 'property_card',
    slotKey: 'tarjeta_propiedad',
    category: 'tarjeta_propiedad',
    label: 'Tarjeta / Licencia de tránsito',
    subtitle: 'Datos del vehículo y propietario',
  },
  {
    filename: 'plate_photo.jpg',
    stem: 'plate_photo',
    slotKey: 'placa',
    category: 'vehiculo',
    label: 'Foto de placa en vivo',
    subtitle: 'Verificación visual de la matrícula',
  },
];

export interface ResolvedCanonicalKycFile {
  slotKey: KycDocumentSlotKey;
  category: DocumentPhotoCategory;
  label: string;
  subtitle: string;
  filename: string;
  storagePath: string;
  url: string;
}

async function createSignedUrlIfExists(
  storagePath: string,
  options?: { forceSign?: boolean }
): Promise<string | null> {
  const cleanPath = storagePath.trim().replace(/^\/+/, '');
  if (!cleanPath) return null;

  const cacheKey = `${KYC_STORAGE_BUCKET}:${cleanPath}`;
  if (!options?.forceSign) {
    const cached = signedUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && cached.source === 'signed' && cached.url) {
      return cached.url;
    }
    const missingUntil = missingStoragePathCache.get(cacheKey);
    if (missingUntil && missingUntil > Date.now()) {
      return null;
    }
    const inFlight = inFlightCreateSignedMap.get(cacheKey);
    if (inFlight) return inFlight;
  }

  const supabase = getSupabaseClient();
  const task = (async (): Promise<string | null> => {
    try {
      const { data, error } = await withTimeout(
        supabase.storage
          .from(KYC_STORAGE_BUCKET)
          .createSignedUrl(cleanPath, 3600),
        8000,
        `Firma directa de ${cleanPath}`
      );

      if (!error && data?.signedUrl) {
        missingStoragePathCache.delete(cacheKey);
        signedUrlCache.set(cacheKey, {
          url: data.signedUrl,
          source: 'signed',
          storagePath: cleanPath,
          expiresAt: Date.now() + SIGNED_URL_TTL_MS,
        });
        return data.signedUrl;
      }

      missingStoragePathCache.set(
        cacheKey,
        Date.now() + MISSING_FILE_CACHE_TTL_MS
      );
      return null;
    } catch {
      return null;
    } finally {
      inFlightCreateSignedMap.delete(cacheKey);
    }
  })();

  if (!options?.forceSign) {
    inFlightCreateSignedMap.set(cacheKey, task);
  }
  return task;
}

/**
 * Resolves the real KYC files saved inside `kyc-documentos/{userId}/` on demand
 * with in-memory Map caching and folder listing first so missing files never spam createSignedUrl.
 */
export async function resolveUserStorageKycFiles(
  user: MoxiUser,
  options?: { forceSign?: boolean }
): Promise<Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>> {
  const primaryFolder = (user.id || '').trim().replace(/^\/+|\/+$/g, '');
  if (!primaryFolder) return {};

  const isPlainPassenger = user.rol === 'pasajero' && !user.has_vehiculo_doc;
  const cacheKey = `${primaryFolder}:${isPlainPassenger ? 'p' : 'd'}`;

  if (!options?.forceSign) {
    const cached = userStorageKycCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const inFlight = inFlightUserStorageKycMap.get(cacheKey);
    if (inFlight) return inFlight;
  }

  const task = (async (): Promise<
    Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>
  > => {
    const specsToCheck = isPlainPassenger
      ? CANONICAL_KYC_STORAGE_FILES.filter(
          (spec) =>
            spec.slotKey === 'avatar' ||
            spec.slotKey === 'cedula_frente' ||
            spec.slotKey === 'cedula_reverso'
        )
      : CANONICAL_KYC_STORAGE_FILES;

    const candidateFolders = isPlainPassenger
      ? [primaryFolder]
      : [
          primaryFolder,
          `${primaryFolder}/moto`,
          `${primaryFolder}/carro`,
          `${primaryFolder}/taxi`,
        ];

    const result: Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>> = {};

    // List folders once (cached) instead of probing 40+ speculative signed URLs
    const listResults = await Promise.all(
      candidateFolders.map(async (folder) => ({
        folder,
        ...(await listStorageFolderCached(folder, { forceRefresh: options?.forceSign })),
      }))
    );

    const anyListSucceeded = listResults.some((r) => r.ok);
    const listedPaths: string[] = [];
    for (const r of listResults) {
      if (!r.ok) continue;
      for (const item of r.items) {
        if (!item?.name || item.name.startsWith('.')) continue;
        if (item.id === null && !IMAGE_EXTENSION_RE.test(item.name)) continue;
        listedPaths.push(`${r.folder}/${item.name}`);
      }
    }

    if (anyListSucceeded) {
      await Promise.allSettled(
        specsToCheck.map(async (spec) => {
          const matchPath = listedPaths.find((fullPath) => {
            const base = (fullPath.split('/').pop() || '').toLowerCase();
            const baseStem = base.replace(/\.[^.]+$/, '');
            return (
              base === spec.filename.toLowerCase() ||
              baseStem === spec.stem ||
              (spec.slotKey === 'placa' && /(placa|plate)/i.test(base))
            );
          });
          if (!matchPath) return;
          const signedUrl = await createSignedUrlIfExists(matchPath, options);
          if (signedUrl) {
            result[spec.slotKey] = {
              slotKey: spec.slotKey,
              category: spec.category,
              label: spec.label,
              subtitle: spec.subtitle,
              filename: matchPath.split('/').pop() || spec.filename,
              storagePath: matchPath,
              url: signedUrl,
            };
          }
        })
      );
    } else {
      // Fallback only if Storage.list() failed due to RLS — check root canonical files only
      await Promise.allSettled(
        specsToCheck.map(async (spec) => {
          const storagePath = `${primaryFolder}/${spec.filename}`;
          const signedUrl = await createSignedUrlIfExists(storagePath, options);
          if (signedUrl) {
            result[spec.slotKey] = {
              slotKey: spec.slotKey,
              category: spec.category,
              label: spec.label,
              subtitle: spec.subtitle,
              filename: spec.filename,
              storagePath,
              url: signedUrl,
            };
          }
        })
      );
    }

    userStorageKycCache.set(cacheKey, {
      data: result,
      expiresAt: Date.now() + STORAGE_LIST_CACHE_TTL_MS,
    });
    return result;
  })().finally(() => {
    inFlightUserStorageKycMap.delete(cacheKey);
  });

  if (!options?.forceSign) {
    inFlightUserStorageKycMap.set(cacheKey, task);
  }
  return task;
}

const VEHICLE_CATEGORY_STORAGE_SPECS: Array<{
  filename: string;
  stem: string;
  slotKey: KycDocumentSlotKey;
  category: DocumentPhotoCategory;
  label: string;
  subtitle: string;
}> = [
  {
    filename: 'vehicle_photo.jpg',
    stem: 'vehicle_photo',
    slotKey: 'vehiculo',
    category: 'vehiculo',
    label: 'Foto del vehículo / moto',
    subtitle: 'Fotografía completa del vehículo',
  },
  {
    filename: 'plate_photo.jpg',
    stem: 'plate_photo',
    slotKey: 'placa',
    category: 'vehiculo',
    label: 'Foto de placa en vivo',
    subtitle: 'Verificación visual de la matrícula',
  },
  {
    filename: 'property_card.jpg',
    stem: 'property_card',
    slotKey: 'tarjeta_propiedad',
    category: 'tarjeta_propiedad',
    label: 'Tarjeta / Licencia de tránsito',
    subtitle: 'Datos del vehículo y propietario',
  },
  {
    filename: 'soat.jpg',
    stem: 'soat',
    slotKey: 'soat',
    category: 'soat',
    label: 'SOAT / Seguro',
    subtitle: 'Vigencia y póliza del vehículo',
  },
];

/**
 * Probes Supabase Storage (`kyc-documentos`) strictly scoped to `{userId}/{category}/`
 * with Map caching and cached folder listing so switching tabs or users never freezes.
 */
export async function resolveVehicleCategoryStorageFiles(
  userId: string,
  category: VehicleCategory,
  includeRootFallback = false,
  options?: { forceSign?: boolean }
): Promise<Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>> {
  const primaryFolder = (userId || '').trim().replace(/^\/+|\/+$/g, '');
  if (!primaryFolder) return {};

  const cacheKey = `${primaryFolder}:${category}:${includeRootFallback ? '1' : '0'}`;
  if (!options?.forceSign) {
    const cached = vehicleCategoryStorageCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const inFlight = inFlightVehicleCategoryStorageMap.get(cacheKey);
    if (inFlight) return inFlight;
  }

  const task = (async (): Promise<
    Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>>
  > => {
    const foldersToCheck = includeRootFallback
      ? [`${primaryFolder}/${category}`, primaryFolder]
      : [`${primaryFolder}/${category}`];

    const result: Partial<Record<KycDocumentSlotKey, ResolvedCanonicalKycFile>> = {};

    const listResults = await Promise.all(
      foldersToCheck.map(async (folder) => ({
        folder,
        ...(await listStorageFolderCached(folder, { forceRefresh: options?.forceSign })),
      }))
    );

    const anyListSucceeded = listResults.some((r) => r.ok);
    const listedPaths: string[] = [];
    for (const r of listResults) {
      if (!r.ok) continue;
      for (const item of r.items) {
        if (!item?.name || item.name.startsWith('.')) continue;
        if (item.id === null && !IMAGE_EXTENSION_RE.test(item.name)) continue;
        listedPaths.push(`${r.folder}/${item.name}`);
      }
    }

    if (anyListSucceeded) {
      await Promise.allSettled(
        VEHICLE_CATEGORY_STORAGE_SPECS.map(async (spec) => {
          const matchPath = listedPaths.find((fullPath) => {
            const base = (fullPath.split('/').pop() || '').toLowerCase();
            const baseStem = base.replace(/\.[^.]+$/, '');
            if (base === spec.filename.toLowerCase() || baseStem === spec.stem) {
              return true;
            }
            if (spec.slotKey === 'placa' && /(placa|plate)/i.test(base)) return true;
            if (
              spec.slotKey === 'tarjeta_propiedad' &&
              /(property|tarjeta|propiedad|transito)/i.test(base)
            ) {
              return true;
            }
            if (
              spec.slotKey === 'vehiculo' &&
              /(vehiculo|vehicle|foto_vehiculo|foto_moto|foto_carro)/i.test(base)
            ) {
              return true;
            }
            if (spec.slotKey === 'soat' && /(soat|seguro|poliza)/i.test(base)) {
              return true;
            }
            return false;
          });
          if (!matchPath) return;
          const signedUrl = await createSignedUrlIfExists(matchPath, options);
          if (signedUrl) {
            result[spec.slotKey] = {
              slotKey: spec.slotKey,
              category: spec.category,
              label: spec.label,
              subtitle: spec.subtitle,
              filename: matchPath.split('/').pop() || spec.filename,
              storagePath: matchPath,
              url: signedUrl,
            };
          }
        })
      );
    } else {
      await Promise.allSettled(
        VEHICLE_CATEGORY_STORAGE_SPECS.map(async (spec) => {
          for (const folder of foldersToCheck) {
            const storagePath = `${folder}/${spec.filename}`;
            const signedUrl = await createSignedUrlIfExists(storagePath, options);
            if (signedUrl) {
              result[spec.slotKey] = {
                slotKey: spec.slotKey,
                category: spec.category,
                label: spec.label,
                subtitle: spec.subtitle,
                filename: spec.filename,
                storagePath,
                url: signedUrl,
              };
              return;
            }
          }
        })
      );
    }

    vehicleCategoryStorageCache.set(cacheKey, {
      data: result,
      expiresAt: Date.now() + STORAGE_LIST_CACHE_TTL_MS,
    });
    return result;
  })().finally(() => {
    inFlightVehicleCategoryStorageMap.delete(cacheKey);
  });

  if (!options?.forceSign) {
    inFlightVehicleCategoryStorageMap.set(cacheKey, task);
  }
  return task;
}

/**
 * Lists loose vehicle files sitting at the root `{userId}/` folder in Storage
 * (such as `plate_photo.jpg` or `property_card.jpg`) without assigning them to Moto by default.
 */
export async function listUnassignedRootVehicleStorageFiles(
  userId: string
): Promise<ResolvedCanonicalKycFile[]> {
  const primaryFolder = (userId || '').trim().replace(/^\/+|\/+$/g, '');
  if (!primaryFolder) return [];

  const cacheKey = primaryFolder.toLowerCase();
  const cached = unassignedRootFilesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const inFlight = inFlightUnassignedRootFilesMap.get(cacheKey);
  if (inFlight) return inFlight;

  const task = (async (): Promise<ResolvedCanonicalKycFile[]> => {
    const rootFiles: ResolvedCanonicalKycFile[] = [];
    try {
      const { ok, items } = await listStorageFolderCached(primaryFolder);
      if (!ok || items.length === 0) {
        unassignedRootFilesCache.set(cacheKey, {
          data: [],
          expiresAt: Date.now() + STORAGE_LIST_CACHE_TTL_MS,
        });
        return [];
      }

      const tasks: Promise<void>[] = [];
      for (const item of items) {
        if (!item?.name || item.name.startsWith('.')) continue;
        if (item.id === null && !IMAGE_EXTENSION_RE.test(item.name)) continue;

        const lower = item.name.toLowerCase();
        let matchedSpec = VEHICLE_CATEGORY_STORAGE_SPECS.find(
          (s) =>
            lower === s.filename ||
            lower.replace(/\.[^.]+$/, '') === s.stem
        );

        if (!matchedSpec) {
          if (/(placa|plate)/i.test(lower)) {
            matchedSpec = VEHICLE_CATEGORY_STORAGE_SPECS.find((s) => s.slotKey === 'placa');
          } else if (/(vehiculo|vehicle|foto_vehiculo|foto_moto|foto_carro)/i.test(lower)) {
            matchedSpec = VEHICLE_CATEGORY_STORAGE_SPECS.find((s) => s.slotKey === 'vehiculo');
          } else if (/(property|tarjeta|propiedad|transito)/i.test(lower)) {
            matchedSpec = VEHICLE_CATEGORY_STORAGE_SPECS.find((s) => s.slotKey === 'tarjeta_propiedad');
          } else if (/(soat|seguro|poliza)/i.test(lower)) {
            matchedSpec = VEHICLE_CATEGORY_STORAGE_SPECS.find((s) => s.slotKey === 'soat');
          }
        }

        if (!matchedSpec) continue;

        const spec = matchedSpec;
        const storagePath = `${primaryFolder}/${item.name}`;
        tasks.push(
          createSignedUrlIfExists(storagePath).then((signedUrl) => {
            if (signedUrl) {
              rootFiles.push({
                slotKey: spec.slotKey,
                category: spec.category,
                label: spec.label,
                subtitle: `Archivo suelto en raíz: ${item.name}`,
                filename: item.name,
                storagePath,
                url: signedUrl,
              });
            }
          })
        );
      }

      await Promise.allSettled(tasks);
      unassignedRootFilesCache.set(cacheKey, {
        data: rootFiles,
        expiresAt: Date.now() + STORAGE_LIST_CACHE_TTL_MS,
      });
    } catch {
      // Ignore Storage list errors silently
    }
    return rootFiles;
  })().finally(() => {
    inFlightUnassignedRootFilesMap.delete(cacheKey);
  });

  inFlightUnassignedRootFilesMap.set(cacheKey, task);
  return task;
}

/**
 * Moves a vehicle record (updating `tipo_vehiculo`/`categoria` in `vehiculos_documentos`)
 * or loose root Storage files (`{userId}/{file}` -> `{userId}/{targetCategory}/{file}`)
 * into the selected category (`moto` | `carro` | `taxi`) without mixing categories.
 */
export async function moveVehicleOrStorageToCategory(
  user: MoxiUser,
  targetCategory: VehicleCategory,
  options?: {
    vehicleRowId?: string;
    rootStorageFiles?: ResolvedCanonicalKycFile[];
  }
): Promise<{
  updatedTables: string[];
  movedStorageCount: number;
  updatedUserPatch: Partial<MoxiUser>;
}> {
  const supabase = getSupabaseClient();
  const primaryFolder = (user.id || '').trim().replace(/^\/+|\/+$/g, '');
  const updatedTables: string[] = [];
  let movedStorageCount = 0;
  const allDocRefs = vehicleDocRefMap.get(user.id) || [];

  // 1. Copy loose root Storage files into `{userId}/{targetCategory}/` if provided
  const movedUrlsBySlot: Partial<Record<KycDocumentSlotKey, { path: string; url: string }>> = {};
  if (primaryFolder && options?.rootStorageFiles && options.rootStorageFiles.length > 0) {
    for (const file of options.rootStorageFiles) {
      const targetPath = `${primaryFolder}/${targetCategory}/${file.filename}`;
      if (file.storagePath === targetPath) continue;
      try {
        const { error: copyErr } = await withTimeout(
          supabase.storage
            .from(KYC_STORAGE_BUCKET)
            .copy(file.storagePath, targetPath),
          10000,
          `Copia de ${file.filename} a ${targetCategory}`
        );
        if (!copyErr) {
          movedStorageCount += 1;
          // Remove loose file from root so it doesn't stay unassigned
          await supabase.storage
            .from(KYC_STORAGE_BUCKET)
            .remove([file.storagePath])
            .catch(() => undefined);
          const signed = await createSignedUrlIfExists(targetPath, { forceSign: true });
          movedUrlsBySlot[file.slotKey] = {
            path: targetPath,
            url: signed || file.url,
          };
        }
      } catch {
        // Fallback: keep reference if copy isn't permitted by Storage policy
      }
    }
  }

  // 2. Update vehiculos_documentos row category if vehicleRowId points to a real row
  let nextVehicles = [...(user.vehiculos_registrados || [])];
  if (options?.vehicleRowId) {
    const docRef = allDocRefs.find((r) => r.rowId === options.vehicleRowId);
    if (docRef) {
      const typeCandidates = [
        'tipo_vehiculo',
        'vehiculo_tipo',
        'categoria',
        'categoria_vehiculo',
        'vehicle_type',
        'vehicle_category',
        'tipo',
      ];
      const groups = [{ candidates: typeCandidates, value: targetCategory }];
      const patch = pickExistingColumnPatch(docRef.rawRow, groups);
      const rowIdCol =
        docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
          ? 'id'
          : docRef.filterColumn;
      const rowIdVal =
        rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
      const ok = await applySafeRowUpdate(
        VEHICLE_DOCS_TABLE,
        rowIdCol,
        rowIdVal,
        docRef.rawRow,
        groups,
        Object.keys(patch).length > 0 ? patch : { tipo_vehiculo: targetCategory },
        `Reasignación de vehículo a ${targetCategory} en ${VEHICLE_DOCS_TABLE}`
      );
      if (ok) {
        Object.assign(
          docRef.rawRow,
          Object.keys(patch).length > 0 ? patch : { tipo_vehiculo: targetCategory }
        );
        updatedTables.push(VEHICLE_DOCS_TABLE);
      }
    }

    nextVehicles = nextVehicles.map((v) =>
      v.id === options.vehicleRowId
        ? {
            ...v,
            categoria: targetCategory,
            tipoLabel: formatVehicleCategoryLabel(targetCategory),
            placa_url: movedUrlsBySlot.placa?.url || v.placa_url,
            tarjeta_propiedad_url:
              movedUrlsBySlot.tarjeta_propiedad?.url || v.tarjeta_propiedad_url,
            soat_url: movedUrlsBySlot.soat?.url || v.soat_url,
            rawRow: {
              ...v.rawRow,
              tipo_vehiculo: targetCategory,
            },
          }
        : v
    );
  } else if (options?.rootStorageFiles && options.rootStorageFiles.length > 0) {
    // No DB row yet — create/attach vehicle record in targetCategory
    const { uid: userUid } = resolveUsuarioFilter(user.id, userRefMap.get(user.id), user);
    const fkCol = user.vehiculo_doc_filter_column || 'driver_uid';
    const fkValue = fkCol === 'driver_uid' || fkCol === 'uid' ? userUid : user.id;
    const newRow: RawRow = {
      [fkCol]: fkValue,
      tipo_vehiculo: targetCategory,
      verification_status: user.estado_verificacion === 'aprobado' ? 'APROBADO' : (user.estado_verificacion || 'PENDIENTE').toUpperCase(),
      ...(movedUrlsBySlot.placa?.path ? { plate_photo_path: movedUrlsBySlot.placa.path } : {}),
      ...(movedUrlsBySlot.tarjeta_propiedad?.path
        ? { property_card_path: movedUrlsBySlot.tarjeta_propiedad.path }
        : {}),
      ...(movedUrlsBySlot.soat?.path ? { soat_path: movedUrlsBySlot.soat.path } : {}),
    };
    let persistedRow = newRow;
    try {
      const { data, error } = await withTimeout(
        supabase
          .from(VEHICLE_DOCS_TABLE)
          .insert([newRow])
          .select()
          .single(),
        8000,
        `Creación de vehículo ${targetCategory} en ${VEHICLE_DOCS_TABLE}`
      );
      if (!error && data) {
        persistedRow = data as RawRow;
        updatedTables.push(VEHICLE_DOCS_TABLE);
      }
    } catch {
      // Proceed locally if insert blocked by RLS
    }

    const rowId = getVehicleRowUniqueId(persistedRow, nextVehicles.length);
    const fallbackRootFile = (slot: KycDocumentSlotKey) =>
      movedUrlsBySlot[slot]?.url ||
      options.rootStorageFiles?.find((f) => f.slotKey === slot)?.url ||
      null;

    nextVehicles = [
      ...nextVehicles,
      {
        id: rowId,
        filterColumn: fkCol,
        filterValue: user.id,
        categoria: targetCategory,
        tipoLabel: formatVehicleCategoryLabel(targetCategory),
        placa: user.vehiculo_placa || 'Sin placa',
        marca: user.vehiculo_marca,
        modelo: user.vehiculo_modelo,
        color: user.vehiculo_color,
        anio: user.vehiculo_anio,
        estado_verificacion: user.estado_verificacion || 'pendiente',
        motivo_rechazo: null,
        placa_url: fallbackRootFile('placa'),
        tarjeta_propiedad_url: fallbackRootFile('tarjeta_propiedad'),
        soat_url: fallbackRootFile('soat'),
        soat_vencimiento: user.soat_vencimiento || null,
        licencia_url: user.licencia_url,
        vehiculo_url: null,
        documentos: [],
        rawRow: persistedRow,
      },
    ];
  }

  invalidateUserStorageCaches(user.id);

  return {
    updatedTables,
    movedStorageCount,
    updatedUserPatch: {
      has_vehiculo_doc: nextVehicles.length > 0 || user.has_vehiculo_doc,
      vehiculo_tipo: formatVehicleCategoryLabel(targetCategory),
      vehiculos_registrados: nextVehicles,
      raw_vehiculo_docs: nextVehicles.map((v) => v.rawRow),
    },
  };
}

/**
 * Lists files inside the user's folder(s) in Supabase Storage bucket `kyc-documentos`
 * and locates any image matching placa, plate, vehiculo, or moto.
 */
export async function findUserPlatePhotoInStorage(user: MoxiUser): Promise<{
  url: string | null;
  storagePath: string | null;
  listedFolders: string[];
  allFiles: string[];
}> {
  const supabase = getSupabaseClient();
  const folders = collectUserStorageFolders(user);
  const usedOtherIdentities = new Set<string>();

  const registerUsed = (val: string | null | undefined) => {
    if (!val) return;
    const canon = canonicalizePhotoIdentity(val);
    if (canon) usedOtherIdentities.add(canon);
  };
  registerUsed(user.avatar_url);
  registerUsed(user.selfie_url);
  registerUsed(user.cedula_url);
  registerUsed(user.cedula_reverso_url);
  registerUsed(user.licencia_url);
  registerUsed(user.licencia_reverso_url);
  registerUsed(user.tarjeta_propiedad_url);
  registerUsed(user.soat_url);
  user.documentos_galeria.forEach((p) => {
    if (p.slotKey !== 'placa' && p.slotKey !== 'vehiculo' && p.slotKey !== 'otro') {
      registerUsed(p.rawPath || p.url);
    }
  });

  const allFiles: string[] = [];
  const matches: Array<{ path: string; priority: number }> = [];
  const visitedFolders = new Set<string>();

  const listFolder = async (folder: string, depth: number): Promise<void> => {
    const cleanFolder = folder.replace(/^\/+|\/+$/g, '');
    if (!cleanFolder || visitedFolders.has(cleanFolder) || depth > 2) return;
    visitedFolders.add(cleanFolder);

    try {
      const { data, error } = await withTimeout(
        supabase.storage
          .from(KYC_STORAGE_BUCKET)
          .list(cleanFolder, { limit: 100 }),
        8000,
        `Listado de ${KYC_STORAGE_BUCKET}/${cleanFolder}`
      );
      if (error || !Array.isArray(data)) return;

      for (const item of data) {
        if (!item?.name || item.name.startsWith('.')) continue;
        const fullPath = `${cleanFolder}/${item.name}`;

        // Subfolder entries in Supabase Storage typically have metadata === null or id === null
        const looksLikeFolder =
          item.id === null && !IMAGE_EXTENSION_RE.test(item.name);
        if (looksLikeFolder) {
          await listFolder(fullPath, depth + 1);
          continue;
        }

        allFiles.push(fullPath);
        const canon = canonicalizePhotoIdentity(fullPath);
        if (usedOtherIdentities.has(canon)) continue;

        const lower = item.name.toLowerCase();
        if (/(placa|plate)/i.test(lower)) {
          matches.push({ path: fullPath, priority: 3 });
        } else if (/(vehiculo|vehicle|moto|carro)/i.test(lower)) {
          matches.push({ path: fullPath, priority: 2 });
        }
      }
    } catch {
      // Ignore unreachable folders silently
    }
  };

  for (const folder of folders) {
    await listFolder(folder, 0);
  }

  matches.sort((a, b) => b.priority - a.priority);
  const best = matches[0];

  if (!best) {
    return {
      url: null,
      storagePath: null,
      listedFolders: Array.from(visitedFolders),
      allFiles,
    };
  }

  const signed = await resolveKycPhotoUrl(best.path, { forceSign: true });
  return {
    url: signed.url || null,
    storagePath: best.path,
    listedFolders: Array.from(visitedFolders),
    allFiles,
  };
}

/**
 * Uploads or replaces the driver's live license plate photo in Supabase Storage
 * (`kyc-documentos`) and updates the matching existing column in usuarios / vehiculos_documentos.
 */
export async function uploadDriverPlatePhoto(
  user: MoxiUser,
  file: File,
  options?: {
    vehicleCategory?: VehicleCategory;
    vehicleRowId?: string;
  }
): Promise<{
  storagePath: string;
  signedUrl: string;
  updatedTables: string[];
  updatedUserPatch: Partial<MoxiUser>;
}> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona un archivo de imagen válido (JPG, PNG o WebP).');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('La imagen supera el tamaño máximo permitido de 12 MB.');
  }

  const supabase = getSupabaseClient();
  const targetFolder = (user.id || '').trim().replace(/^\/+|\/+$/g, '');
  if (!targetFolder) {
    throw new Error('No se encontró el ID exacto del usuario para subir la foto.');
  }
  const rawExt = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const ext = /^(jpg|jpeg|png|webp|gif|avif|heic)$/.test(rawExt) ? rawExt : 'jpg';
  const normalizedExt = ext === 'jpeg' ? 'jpg' : ext;
  const subPrefix = options?.vehicleCategory ? `${options.vehicleCategory}/` : '';
  const storagePath = `${targetFolder}/${subPrefix}plate_photo.${normalizedExt}`;

  const { error: uploadError } = await withTimeout(
    supabase.storage.from(KYC_STORAGE_BUCKET).upload(storagePath, file, {
      upsert: true,
      contentType: file.type || 'image/jpeg',
    }),
    15000,
    `Subida de foto de placa en ${KYC_STORAGE_BUCKET}`
  );

  if (uploadError) {
    throw new Error(
      `Error al subir imagen a ${KYC_STORAGE_BUCKET}: ${uploadError.message}`
    );
  }

  const cacheKey = `${KYC_STORAGE_BUCKET}:${storagePath}`;
  signedUrlCache.delete(cacheKey);
  missingStoragePathCache.delete(cacheKey);
  invalidateUserStorageCaches(user.id);

  const signed = await resolveKycPhotoUrl(storagePath, { forceSign: true });
  const finalUrl = signed.url || storagePath;

  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const allDocRefs = vehicleDocRefMap.get(user.id) || [];
  const scopedDocRefs = options?.vehicleRowId
    ? allDocRefs.filter((r) => r.rowId === options.vehicleRowId)
    : allDocRefs;
  const updatedTables: string[] = [];

  const updateRowWithBestCol = async (
    table: string,
    filterCol: string,
    filterVal: string,
    rawRow: RawRow
  ) => {
    const keys = Object.keys(rawRow);
    const col =
      PLATE_COLUMN_WRITE_CANDIDATES.find((c) => keys.includes(c)) ||
      VEHICLE_COLUMN_WRITE_CANDIDATES.find((c) => keys.includes(c));
    if (!col) return false;
    const patch: RawRow = { [col]: storagePath };
    const { error } = await withTimeout(
      supabase.from(table).update(patch).eq(filterCol, filterVal),
      10000,
      `Actualización de ${col} en ${table}`
    );
    if (error) {
      if (isTableNotFoundError(error)) return false;
      throw new Error(formatPostgrestError(table, error));
    }
    Object.assign(rawRow, patch);
    if (!updatedTables.includes(table)) updatedTables.push(table);
    return true;
  };

  for (const docRef of scopedDocRefs) {
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    await updateRowWithBestCol(
      VEHICLE_DOCS_TABLE,
      rowIdCol,
      rowIdVal,
      docRef.rawRow
    );
  }
  if (!options?.vehicleRowId) {
    await updateRowWithBestCol(USERS_TABLE, idCol, idVal, rawUsuario);
  }

  const nextPhoto: UserDocumentPhoto = {
    id: `${options?.vehicleRowId || 'user'}:placa_upload`,
    fieldKey: 'plate_photo_path',
    sourceTable: scopedDocRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE,
    category: 'vehiculo',
    slotKey: 'placa',
    label: 'Foto de placa en vivo',
    subtitle: 'Verificación visual de la matrícula',
    url: finalUrl,
    rawPath: storagePath,
    estado: 'pendiente',
    motivo_rechazo: null,
    vehicleCategory: options?.vehicleCategory,
    vehicleRowId: options?.vehicleRowId,
  };

  const nextVehicles = (user.vehiculos_registrados || []).map((vehicle) => {
    if (!options?.vehicleRowId || vehicle.id !== options.vehicleRowId) {
      return vehicle;
    }
    return {
      ...vehicle,
      placa_url: finalUrl,
      documentos: [
        ...vehicle.documentos.filter((d) => d.slotKey !== 'placa'),
        nextPhoto,
      ],
    };
  });

  const nextGallery = deduplicateGalleryPhotos([
    ...user.documentos_galeria.filter((d) =>
      options?.vehicleRowId
        ? !(d.vehicleRowId === options.vehicleRowId && d.slotKey === 'placa')
        : d.slotKey !== 'placa'
    ),
    nextPhoto,
  ]);

  return {
    storagePath,
    signedUrl: finalUrl,
    updatedTables,
    updatedUserPatch: {
      placa_url: options?.vehicleRowId ? user.placa_url || finalUrl : finalUrl,
      vehiculos_registrados: nextVehicles,
      documentos_galeria: nextGallery,
      raw_usuario: { ...rawUsuario },
      raw_vehiculo_doc: allDocRefs[0]?.rawRow ? { ...allDocRefs[0].rawRow } : user.raw_vehiculo_doc,
    },
  };
}

/**
 * Uploads or replaces the driver's full vehicle photo in Supabase Storage
 * (`kyc-documentos`) and updates the matching existing column in usuarios / vehiculos_documentos.
 */
export async function uploadDriverVehiclePhoto(
  user: MoxiUser,
  file: File,
  options?: {
    vehicleCategory?: VehicleCategory;
    vehicleRowId?: string;
  }
): Promise<{
  storagePath: string;
  signedUrl: string;
  updatedTables: string[];
  updatedUserPatch: Partial<MoxiUser>;
}> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona un archivo de imagen válido (JPG, PNG o WebP).');
  }
  if (file.size > 12 * 1024 * 1024) {
    throw new Error('La imagen supera el tamaño máximo permitido de 12 MB.');
  }

  const supabase = getSupabaseClient();
  const targetFolder = (user.id || '').trim().replace(/^\/+|\/+$/g, '');
  if (!targetFolder) {
    throw new Error('No se encontró el ID exacto del usuario para subir la foto.');
  }
  const rawExt = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const ext = /^(jpg|jpeg|png|webp|gif|avif|heic)$/.test(rawExt) ? rawExt : 'jpg';
  const normalizedExt = ext === 'jpeg' ? 'jpg' : ext;
  const subPrefix = options?.vehicleCategory ? `${options.vehicleCategory}/` : '';
  const storagePath = `${targetFolder}/${subPrefix}vehicle_photo.${normalizedExt}`;

  const { error: uploadError } = await withTimeout(
    supabase.storage.from(KYC_STORAGE_BUCKET).upload(storagePath, file, {
      upsert: true,
      contentType: file.type || 'image/jpeg',
    }),
    15000,
    `Subida de foto del vehículo en ${KYC_STORAGE_BUCKET}`
  );

  if (uploadError) {
    throw new Error(
      `Error al subir imagen a ${KYC_STORAGE_BUCKET}: ${uploadError.message}`
    );
  }

  const cacheKey = `${KYC_STORAGE_BUCKET}:${storagePath}`;
  signedUrlCache.delete(cacheKey);
  missingStoragePathCache.delete(cacheKey);
  invalidateUserStorageCaches(user.id);

  const signed = await resolveKycPhotoUrl(storagePath, { forceSign: true });
  const finalUrl = signed.url || storagePath;

  const ref = userRefMap.get(user.id);
  const idCol = ref?.idColumn || user.id_column || 'id';
  const idVal = ref?.idValue || user.id;
  const rawUsuario = ref?.rawRow || user.raw_usuario || {};
  const allDocRefs = vehicleDocRefMap.get(user.id) || [];
  const scopedDocRefs = options?.vehicleRowId
    ? allDocRefs.filter((r) => r.rowId === options.vehicleRowId)
    : allDocRefs;
  const updatedTables: string[] = [];

  const updateRowWithBestCol = async (
    table: string,
    filterCol: string,
    filterVal: string,
    rawRow: RawRow
  ) => {
    const keys = Object.keys(rawRow);
    const col = VEHICLE_COLUMN_WRITE_CANDIDATES.find((c) => keys.includes(c));
    if (!col) return false;
    const patch: RawRow = { [col]: storagePath };
    const { error } = await withTimeout(
      supabase.from(table).update(patch).eq(filterCol, filterVal),
      10000,
      `Actualización de ${col} en ${table}`
    );
    if (error) {
      if (isTableNotFoundError(error)) return false;
      throw new Error(formatPostgrestError(table, error));
    }
    Object.assign(rawRow, patch);
    if (!updatedTables.includes(table)) updatedTables.push(table);
    return true;
  };

  for (const docRef of scopedDocRefs) {
    const rowIdCol =
      docRef.rawRow.id !== undefined && docRef.rawRow.id !== null
        ? 'id'
        : docRef.filterColumn;
    const rowIdVal =
      rowIdCol === 'id' ? String(docRef.rawRow.id) : docRef.filterValue;
    await updateRowWithBestCol(
      VEHICLE_DOCS_TABLE,
      rowIdCol,
      rowIdVal,
      docRef.rawRow
    );
  }
  if (!options?.vehicleRowId) {
    await updateRowWithBestCol(USERS_TABLE, idCol, idVal, rawUsuario);
  }

  const nextPhoto: UserDocumentPhoto = {
    id: `${options?.vehicleRowId || 'user'}:vehiculo_upload`,
    fieldKey: 'vehiculo_path',
    sourceTable: scopedDocRefs.length > 0 ? VEHICLE_DOCS_TABLE : USERS_TABLE,
    category: 'vehiculo',
    slotKey: 'vehiculo',
    label: 'Foto del vehículo / moto',
    subtitle: 'Fotografía completa del vehículo',
    url: finalUrl,
    rawPath: storagePath,
    estado: 'pendiente',
    motivo_rechazo: null,
    vehicleCategory: options?.vehicleCategory,
    vehicleRowId: options?.vehicleRowId,
  };

  const nextVehicles = (user.vehiculos_registrados || []).map((vehicle) => {
    if (!options?.vehicleRowId || vehicle.id !== options.vehicleRowId) {
      return vehicle;
    }
    return {
      ...vehicle,
      vehiculo_url: finalUrl,
      documentos: [
        ...vehicle.documentos.filter((d) => d.slotKey !== 'vehiculo'),
        nextPhoto,
      ],
    };
  });

  const nextGallery = deduplicateGalleryPhotos([
    ...user.documentos_galeria.filter((d) =>
      options?.vehicleRowId
        ? !(d.vehicleRowId === options.vehicleRowId && d.slotKey === 'vehiculo')
        : d.slotKey !== 'vehiculo'
    ),
    nextPhoto,
  ]);

  return {
    storagePath,
    signedUrl: finalUrl,
    updatedTables,
    updatedUserPatch: {
      vehiculo_url: options?.vehicleRowId ? user.vehiculo_url || finalUrl : finalUrl,
      vehiculos_registrados: nextVehicles,
      documentos_galeria: nextGallery,
      raw_usuario: { ...rawUsuario },
      raw_vehiculo_doc: allDocRefs[0]?.rawRow ? { ...allDocRefs[0].rawRow } : user.raw_vehiculo_doc,
    },
  };
}

export interface ExtraStorageFile {
  name: string;
  storagePath: string;
  url: string;
  folder: string;
  updated_at?: string | null;
}

/**
 * Lists all files inside kyc-documentos/{userId}/ (including subfolders like /moto, /carro, /taxi)
 * and generates signed URLs for each, so that any file not assigned to primary cards
 * can be displayed in the additional documents gallery at the bottom.
 */
export async function listAllUserStorageFiles(
  userId: string
): Promise<ExtraStorageFile[]> {
  const primaryFolder = (userId || '').trim().replace(/^\/+|\/+$/g, '');
  if (!primaryFolder) return [];

  const cacheKey = primaryFolder.toLowerCase();
  const cached = allUserStorageFilesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const inFlight = inFlightAllUserStorageFilesMap.get(cacheKey);
  if (inFlight) return inFlight;

  const task = (async (): Promise<ExtraStorageFile[]> => {
    const foldersToScan = [
      primaryFolder,
      `${primaryFolder}/moto`,
      `${primaryFolder}/carro`,
      `${primaryFolder}/taxi`,
    ];

    const listResults = await Promise.all(
      foldersToScan.map(async (folder) => ({
        folder,
        ...(await listStorageFolderCached(folder)),
      }))
    );

    const foundFiles: ExtraStorageFile[] = [];
    const seenPaths = new Set<string>();
    const tasks: Promise<void>[] = [];

    for (const r of listResults) {
      if (!r.ok) continue;
      for (const item of r.items) {
        if (!item?.name || item.name.startsWith('.')) continue;
        if (item.id === null && !IMAGE_EXTENSION_RE.test(item.name)) continue;
        const storagePath = `${r.folder}/${item.name}`;
        const canon = storagePath.toLowerCase();
        if (seenPaths.has(canon)) continue;
        seenPaths.add(canon);

        const folder = r.folder;
        tasks.push(
          createSignedUrlIfExists(storagePath).then((signed) => {
            if (signed) {
              foundFiles.push({
                name: item.name,
                storagePath,
                url: signed,
                folder,
                updated_at: item.updated_at || item.created_at || null,
              });
            }
          })
        );
      }
    }

    await Promise.allSettled(tasks);
    allUserStorageFilesCache.set(cacheKey, {
      data: foundFiles,
      expiresAt: Date.now() + STORAGE_LIST_CACHE_TTL_MS,
    });
    return foundFiles;
  })().finally(() => {
    inFlightAllUserStorageFilesMap.delete(cacheKey);
  });

  inFlightAllUserStorageFilesMap.set(cacheKey, task);
  return task;
}

export const supabaseService = {
  fetchUserProfileByAuth,
  fetchAllUsers,
  fetchAllTrips,
  fetchOpenSupportTicketsCount,
  unblockUserWithResetRating,
  approveDriverAccount,
  rejectDriverAccount,
  setUserVerificationStatus,
  deleteUserCompletely,
  updateTeamMemberRole,
  saveUserAndDocsChanges,
  updateIndividualDocumentStatus,
  updateDriverLicenseExpiry,
  updateVehicleSoatExpiry,
  updateVehicleHeaderDetails,
  toggleUserModalityStatus,
  listUnassignedRootVehicleStorageFiles,
  moveVehicleOrStorageToCategory,
  findUserPlatePhotoInStorage,
  resolveUserStorageKycFiles,
  resolveVehicleCategoryStorageFiles,
  uploadDriverPlatePhoto,
  uploadDriverVehiclePhoto,
  listAllUserStorageFiles,
  canonicalizePhotoIdentity,
  resolveKycPhotoUrl,
  extractKycStoragePath,
  sendTeamPasswordResetEmail,
  fetchNotifications,
  sendMoxiNotification,
};
