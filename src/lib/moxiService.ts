import {
  getSupabaseClient,
  supabaseAnonKey,
  supabaseUrl,
  withTimeout,
} from './supabase';
import type {
  MoxiNotification,
  MoxiTrip,
  MoxiUser,
  UserRole,
  VerificationStatus,
} from '../types/moxi';

type RawRow = Record<string, unknown>;

export const PRIMARY_ADMIN_EMAIL = 'heaven811@gmail.com';

const ENV_USERS_TABLE = (
  import.meta.env.VITE_SUPABASE_USERS_TABLE as string | undefined
)?.trim();
const ENV_TRIPS_TABLE = (
  import.meta.env.VITE_SUPABASE_TRIPS_TABLE as string | undefined
)?.trim();
const ENV_NOTIFICATIONS_TABLE = (
  import.meta.env.VITE_SUPABASE_NOTIFICATIONS_TABLE as string | undefined
)?.trim();

const USER_TABLE_CANDIDATES = Array.from(
  new Set(
    [
      ENV_USERS_TABLE,
      'usuarios',
      'profiles',
      'perfiles',
      'users',
      'cuentas',
    ].filter((t): t is string => Boolean(t))
  )
);

const DRIVER_TABLE_CANDIDATES = ['conductores', 'drivers'];

const TRIPS_TABLE_CANDIDATES = Array.from(
  new Set(
    [
      ENV_TRIPS_TABLE,
      'viajes',
      'rides',
      'trips',
      'carreras',
      'servicios',
      'solicitudes',
      'solicitudes_viaje',
      'bookings',
      'orders',
      'traslados',
    ].filter((t): t is string => Boolean(t))
  )
);

const NOTIFICATIONS_TABLE_CANDIDATES = Array.from(
  new Set(
    [
      ENV_NOTIFICATIONS_TABLE,
      'notificaciones',
      'notifications',
      'mensajes',
      'messages',
      'comunicados',
      'avisos',
      'alerts',
    ].filter((t): t is string => Boolean(t))
  )
);

let cachedUsersTable: string | null = ENV_USERS_TABLE || null;
let cachedDriversTable: string | null = null;
let cachedTripsTable: string | null = ENV_TRIPS_TABLE || null;
let cachedNotificationsTable: string | null = ENV_NOTIFICATIONS_TABLE || null;
let schemaCache: Record<string, string[]> | null = null;
let schemaFetched = false;
const userSourceTableMap = new Map<string, string>();

export function isPrimaryAdminEmail(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const msg = (e.message || '').toLowerCase();
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table')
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
    return v === 'true' || v === '1' || v === 't' || v === 'si' || v === 'sí' || v === 'yes';
  }
  return false;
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
      row.estado_aprobacion,
    ''
  )
    .toLowerCase()
    .trim();

  if (raw === 'aprobado' || raw === 'approved' || raw === 'verificado') return 'aprobado';
  if (raw === 'rechazado' || raw === 'rejected') return 'rechazado';
  if (raw === 'en_revision' || raw === 'in_review' || raw === 'reviewing') return 'en_revision';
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

export function normalizeMoxiUser(
  row: RawRow,
  authEmail?: string | null,
  defaultRole: UserRole = 'pasajero'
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

  return {
    id: asString(row.id ?? row.user_id),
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
    licencia_url: asNullableString(
      row.licencia_url ?? row.foto_licencia ?? row.license_url ?? row.license_photo_url
    ),
    soat_url: asNullableString(row.soat_url ?? row.foto_soat ?? row.soat_photo_url),
    tarjeta_propiedad_url: asNullableString(
      row.tarjeta_propiedad_url ??
        row.foto_tarjeta_propiedad ??
        row.ownership_card_url ??
        row.property_card_url
    ),
    vehiculo_url: asNullableString(
      row.vehiculo_url ?? row.foto_vehiculo ?? row.vehicle_photo_url
    ),
    total_viajes: asNumber(
      row.total_viajes ?? row.viajes_completados ?? row.trips_count ?? row.total_rides,
      0
    ),
    created_at: asString(row.created_at ?? row.creado_en, new Date().toISOString()),
  };
}

export function normalizeMoxiTrip(row: RawRow): MoxiTrip {
  return {
    id: asString(row.id),
    estado: asString(row.estado ?? row.status, 'en_curso').toLowerCase(),
    origen_texto: asString(
      row.origen_texto ??
        row.origen ??
        row.origin ??
        row.origin_address ??
        row.pickup_address ??
        row.direccion_origen,
      'Punto de recogida'
    ),
    destino_texto: asString(
      row.destino_texto ??
        row.destino ??
        row.destination ??
        row.destination_address ??
        row.dropoff_address ??
        row.direccion_destino,
      'Destino asignado'
    ),
    origen_lat: asNullableNumber(
      row.origen_lat ?? row.origin_lat ?? row.pickup_lat ?? row.lat_origen ?? row.start_lat
    ),
    origen_lng: asNullableNumber(
      row.origen_lng ?? row.origin_lng ?? row.pickup_lng ?? row.lng_origen ?? row.start_lng
    ),
    destino_lat: asNullableNumber(
      row.destino_lat ??
        row.destination_lat ??
        row.dropoff_lat ??
        row.lat_destino ??
        row.end_lat
    ),
    destino_lng: asNullableNumber(
      row.destino_lng ??
        row.destination_lng ??
        row.dropoff_lng ??
        row.lng_destino ??
        row.end_lng
    ),
    conductor_id: asNullableString(row.conductor_id ?? row.driver_id),
    pasajero_id: asNullableString(row.pasajero_id ?? row.passenger_id ?? row.rider_id),
    conductor_nombre: asString(
      row.conductor_nombre ?? row.driver_name,
      'Conductor asignado'
    ),
    pasajero_nombre: asString(
      row.pasajero_nombre ?? row.passenger_name ?? row.rider_name,
      'Pasajero'
    ),
    vehiculo_placa: asString(row.vehiculo_placa ?? row.placa ?? row.plate, '—'),
    tarifa: asNullableNumber(row.tarifa ?? row.precio ?? row.fare ?? row.price ?? row.amount),
    created_at: asString(row.created_at ?? row.creado_en, new Date().toISOString()),
  };
}

export function normalizeNotification(row: RawRow): MoxiNotification {
  return {
    id: asString(row.id),
    titulo: asString(row.titulo ?? row.title ?? row.asunto ?? row.subject, 'Comunicado Moxi'),
    mensaje: asString(row.mensaje ?? row.message ?? row.contenido ?? row.body, ''),
    tipo:
      asString(row.tipo ?? row.type, 'masivo').toLowerCase() === 'directo' ||
      asString(row.tipo ?? row.type, '').toLowerCase() === 'direct'
        ? 'directo'
        : 'masivo',
    audiencia: asString(row.audiencia ?? row.audience ?? row.target, 'todos'),
    destinatario_id: asNullableString(
      row.destinatario_id ?? row.recipient_id ?? row.user_id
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
    created_at: asString(row.created_at ?? row.creado_en, new Date().toISOString()),
  };
}

async function fetchOpenApiTableColumns(): Promise<Record<string, string[]> | null> {
  if (schemaFetched) return schemaCache;
  schemaFetched = true;

  if (!supabaseUrl || !supabaseAnonKey) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);

  try {
    const supabase = getSupabaseClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const token = session?.access_token || supabaseAnonKey;

    const response = await fetch(`${supabaseUrl}/rest/v1/`, {
      method: 'GET',
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/openapi+json',
      },
      signal: controller.signal,
    });

    if (!response.ok) return null;

    const doc = (await response.json()) as {
      definitions?: Record<string, { properties?: Record<string, unknown> }>;
      paths?: Record<string, unknown>;
    };

    const map: Record<string, string[]> = {};
    if (doc.definitions) {
      for (const [tableName, def] of Object.entries(doc.definitions)) {
        map[tableName] = Object.keys(def.properties || {}).map((c) =>
          c.toLowerCase()
        );
      }
    } else if (doc.paths) {
      for (const pathKey of Object.keys(doc.paths)) {
        const clean = pathKey.replace(/^\//, '');
        if (clean && !clean.startsWith('rpc/')) {
          map[clean] = [];
        }
      }
    }

    schemaCache = Object.keys(map).length > 0 ? map : null;
    return schemaCache;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function discoverFirstAvailableTable(
  candidates: string[],
  label: string
): Promise<string | null> {
  const supabase = getSupabaseClient();

  const checks = await Promise.allSettled(
    candidates.map(async (tableName) => {
      const { data, error } = await withTimeout(
        supabase.from(tableName).select('*').limit(1),
        6000,
        `Detección de tabla ${tableName} (${label})`
      );
      if (error) {
        if (isMissingTableError(error)) {
          return { tableName, exists: false, hasRows: false };
        }
        return { tableName, exists: true, hasRows: false };
      }
      return {
        tableName,
        exists: true,
        hasRows: Array.isArray(data) && data.length > 0,
      };
    })
  );

  const existing = checks
    .filter(
      (
        r
      ): r is PromiseFulfilledResult<{
        tableName: string;
        exists: boolean;
        hasRows: boolean;
      }> => r.status === 'fulfilled' && r.value.exists
    )
    .map((r) => r.value);

  const withRows = existing.find((item) => item.hasRows);
  if (withRows) return withRows.tableName;
  if (existing.length > 0) return existing[0].tableName;
  return null;
}

async function resolveUsersTable(): Promise<string> {
  if (cachedUsersTable) return cachedUsersTable;

  const schema = await fetchOpenApiTableColumns();
  const extraCandidates: string[] = [];
  if (schema) {
    for (const [table, cols] of Object.entries(schema)) {
      const hasUserCols =
        (cols.includes('email') || cols.includes('correo')) &&
        (cols.includes('rol') ||
          cols.includes('role') ||
          cols.includes('tipo') ||
          cols.includes('calificacion') ||
          cols.includes('rating') ||
          cols.includes('telefono') ||
          cols.includes('phone'));
      const isTripLike =
        cols.includes('origen') ||
        cols.includes('origin') ||
        cols.includes('destino') ||
        cols.includes('destination');
      if (hasUserCols && !isTripLike) {
        extraCandidates.push(table);
      }
    }
  }

  const ordered = Array.from(new Set([...USER_TABLE_CANDIDATES, ...extraCandidates]));
  const detected = await discoverFirstAvailableTable(ordered, 'usuarios');
  cachedUsersTable = detected || USER_TABLE_CANDIDATES[0];
  return cachedUsersTable;
}

async function resolveDriversTableIfSplit(): Promise<string | null> {
  if (cachedDriversTable) return cachedDriversTable;
  const usersTable = await resolveUsersTable();
  const candidates = DRIVER_TABLE_CANDIDATES.filter((t) => t !== usersTable);
  const detected = await discoverFirstAvailableTable(candidates, 'conductores');
  cachedDriversTable = detected;
  return detected;
}

async function resolveTripsTable(): Promise<{ table: string; missing: boolean }> {
  if (cachedTripsTable) return { table: cachedTripsTable, missing: false };

  const schema = await fetchOpenApiTableColumns();
  const extraCandidates: string[] = [];
  if (schema) {
    for (const [table, cols] of Object.entries(schema)) {
      const hasOrigin =
        cols.includes('origen') ||
        cols.includes('origin') ||
        cols.includes('origen_texto') ||
        cols.includes('origin_address') ||
        cols.includes('pickup_address') ||
        cols.includes('origen_lat') ||
        cols.includes('pickup_lat');
      const hasDest =
        cols.includes('destino') ||
        cols.includes('destination') ||
        cols.includes('destino_texto') ||
        cols.includes('destination_address') ||
        cols.includes('dropoff_address') ||
        cols.includes('destino_lat') ||
        cols.includes('dropoff_lat');
      const hasRideActors =
        (cols.includes('conductor_id') || cols.includes('driver_id')) &&
        (cols.includes('pasajero_id') ||
          cols.includes('passenger_id') ||
          cols.includes('rider_id'));
      if ((hasOrigin && hasDest) || hasRideActors) {
        extraCandidates.push(table);
      }
    }
  }

  const ordered = Array.from(new Set([...TRIPS_TABLE_CANDIDATES, ...extraCandidates]));
  const detected = await discoverFirstAvailableTable(ordered, 'viajes');
  if (!detected) {
    return { table: TRIPS_TABLE_CANDIDATES[0], missing: true };
  }
  cachedTripsTable = detected;
  return { table: detected, missing: false };
}

async function resolveNotificationsTable(): Promise<{
  table: string;
  missing: boolean;
}> {
  if (cachedNotificationsTable) {
    return { table: cachedNotificationsTable, missing: false };
  }

  const schema = await fetchOpenApiTableColumns();
  const extraCandidates: string[] = [];
  if (schema) {
    for (const [table, cols] of Object.entries(schema)) {
      const hasTitle =
        cols.includes('titulo') || cols.includes('title') || cols.includes('asunto');
      const hasBody =
        cols.includes('mensaje') ||
        cols.includes('message') ||
        cols.includes('contenido') ||
        cols.includes('body');
      if (hasTitle && hasBody) {
        extraCandidates.push(table);
      }
    }
  }

  const ordered = Array.from(
    new Set([...NOTIFICATIONS_TABLE_CANDIDATES, ...extraCandidates])
  );
  const detected = await discoverFirstAvailableTable(ordered, 'notificaciones');
  if (!detected) {
    return { table: NOTIFICATIONS_TABLE_CANDIDATES[0], missing: true };
  }
  cachedNotificationsTable = detected;
  return { table: detected, missing: false };
}

export async function getActiveUserTableName(): Promise<string> {
  return resolveUsersTable();
}

export async function getActiveTripsTableName(): Promise<string> {
  const { table } = await resolveTripsTable();
  return table;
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
    licencia_url: null,
    soat_url: null,
    tarjeta_propiedad_url: null,
    vehiculo_url: null,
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
    const table = await resolveUsersTable();

    const { data: byId, error: byIdError } = await withTimeout(
      supabase.from(table).select('*').eq('id', userId).limit(1).maybeSingle(),
      10000,
      `Consulta de perfil por id en ${table}`
    );

    if (byIdError && !isMissingTableError(byIdError)) {
      throw new Error(byIdError.message);
    }

    if (byId) {
      return normalizeMoxiUser(byId as RawRow, cleanEmail);
    }

    if (cleanEmail) {
      const { data: byEmail, error: byEmailError } = await withTimeout(
        supabase
          .from(table)
          .select('*')
          .ilike('email', cleanEmail)
          .limit(1)
          .maybeSingle(),
        10000,
        `Consulta de perfil por email en ${table}`
      );

      if (byEmailError && isMissingColumnError(byEmailError)) {
        const { data: byCorreo, error: byCorreoError } = await withTimeout(
          supabase
            .from(table)
            .select('*')
            .ilike('correo', cleanEmail)
            .limit(1)
            .maybeSingle(),
          10000,
          `Consulta de perfil por correo en ${table}`
        );

        if (byCorreoError && !isMissingTableError(byCorreoError)) {
          throw new Error(byCorreoError.message);
        }

        if (byCorreo) {
          return normalizeMoxiUser(byCorreo as RawRow, cleanEmail);
        }
      } else if (byEmailError && !isMissingTableError(byEmailError)) {
        throw new Error(byEmailError.message);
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

export async function fetchAllUsers(): Promise<MoxiUser[]> {
  const supabase = getSupabaseClient();
  const table = await resolveUsersTable();

  let rows: RawRow[] = [];
  const { data, error } = await withTimeout(
    supabase.from(table).select('*').order('created_at', { ascending: false }),
    10000,
    `Carga de usuarios (${table})`
  );

  if (error) {
    const { data: fallbackData, error: fallbackError } = await withTimeout(
      supabase.from(table).select('*'),
      10000,
      `Carga de usuarios (${table})`
    );
    if (fallbackError) {
      throw new Error(fallbackError.message);
    }
    rows = (fallbackData as RawRow[]) || [];
  } else {
    rows = (data as RawRow[]) || [];
  }

  const mapped = rows.map((row) => {
    const user = normalizeMoxiUser(row);
    userSourceTableMap.set(user.id, table);
    return user;
  });

  // If drivers live in a split table (conductores/drivers) and weren't present in main users table
  const hasDrivers = mapped.some((u) => u.rol === 'conductor');
  if (!hasDrivers) {
    const driversTable = await resolveDriversTableIfSplit();
    if (driversTable) {
      const { data: driverRows, error: driverErr } = await withTimeout(
        supabase.from(driversTable).select('*'),
        10000,
        `Carga de conductores (${driversTable})`
      );
      if (!driverErr && Array.isArray(driverRows) && driverRows.length > 0) {
        const byId = new Map(mapped.map((u) => [u.id, u]));
        for (const dRow of driverRows as RawRow[]) {
          const normalizedDriver = normalizeMoxiUser(dRow, null, 'conductor');
          userSourceTableMap.set(normalizedDriver.id, driversTable);
          const existing = byId.get(normalizedDriver.id);
          if (existing) {
            byId.set(normalizedDriver.id, {
              ...existing,
              ...normalizedDriver,
              nombre:
                normalizedDriver.nombre !== 'Usuario Moxi'
                  ? normalizedDriver.nombre
                  : existing.nombre,
              email: normalizedDriver.email || existing.email,
              telefono:
                normalizedDriver.telefono !== 'No registrado'
                  ? normalizedDriver.telefono
                  : existing.telefono,
            });
          } else {
            byId.set(normalizedDriver.id, normalizedDriver);
          }
        }
        return Array.from(byId.values());
      }
    }
  }

  return mapped;
}

export async function fetchAllTrips(): Promise<{ trips: MoxiTrip[]; missingTable: boolean }> {
  const supabase = getSupabaseClient();
  const { table, missing } = await resolveTripsTable();

  if (missing) {
    return { trips: [], missingTable: true };
  }

  const { data, error } = await withTimeout(
    supabase.from(table).select('*').order('created_at', { ascending: false }).limit(150),
    10000,
    `Carga de viajes (${table})`
  );

  if (error) {
    if (isMissingTableError(error)) {
      return { trips: [], missingTable: true };
    }
    const { data: fallbackData, error: fallbackError } = await withTimeout(
      supabase.from(table).select('*').limit(150),
      10000,
      `Carga de viajes (${table})`
    );
    if (fallbackError) {
      if (isMissingTableError(fallbackError)) {
        return { trips: [], missingTable: true };
      }
      throw new Error(fallbackError.message);
    }
    return {
      trips: ((fallbackData as RawRow[]) || []).map(normalizeMoxiTrip),
      missingTable: false,
    };
  }

  return {
    trips: ((data as RawRow[]) || []).map(normalizeMoxiTrip),
    missingTable: false,
  };
}

export async function unblockUserWithResetRating(userId: string): Promise<void> {
  const supabase = getSupabaseClient();
  const table = userSourceTableMap.get(userId) || (await resolveUsersTable());

  const { error } = await withTimeout(
    supabase
      .from(table)
      .update({
        bloqueado: false,
        calificacion: 2.0,
      })
      .eq('id', userId),
    10000,
    `Desbloqueo de usuario en ${table}`
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: altError } = await withTimeout(
        supabase
          .from(table)
          .update({
            is_blocked: false,
            rating: 2.0,
          })
          .eq('id', userId),
        10000,
        `Desbloqueo de usuario (${table} campos alternos)`
      );
      if (altError) {
        throw new Error(altError.message);
      }
      return;
    }
    throw new Error(error.message);
  }
}

export async function approveDriverAccount(driverId: string): Promise<void> {
  const supabase = getSupabaseClient();
  const table = userSourceTableMap.get(driverId) || (await resolveUsersTable());

  const { error } = await withTimeout(
    supabase
      .from(table)
      .update({
        estado_verificacion: 'aprobado',
        motivo_rechazo: null,
      })
      .eq('id', driverId),
    10000,
    `Aprobación de conductor en ${table}`
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: altError } = await withTimeout(
        supabase
          .from(table)
          .update({
            verificado: true,
          })
          .eq('id', driverId),
        10000,
        `Aprobación de conductor (${table})`
      );
      if (altError) throw new Error(altError.message);
      return;
    }
    throw new Error(error.message);
  }
}

export async function rejectDriverAccount(driverId: string, reason: string): Promise<void> {
  const supabase = getSupabaseClient();
  const table = userSourceTableMap.get(driverId) || (await resolveUsersTable());

  const { error } = await withTimeout(
    supabase
      .from(table)
      .update({
        estado_verificacion: 'rechazado',
        motivo_rechazo: reason.trim(),
      })
      .eq('id', driverId),
    10000,
    `Rechazo de documentos del conductor en ${table}`
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: altError } = await withTimeout(
        supabase
          .from(table)
          .update({
            verificado: false,
            motivo_rechazo: reason.trim(),
          })
          .eq('id', driverId),
        10000,
        `Rechazo de documentos del conductor (${table})`
      );
      if (altError) throw new Error(altError.message);
      return;
    }
    throw new Error(error.message);
  }
}

export async function updateTeamMemberRole(
  userId: string,
  newRole: UserRole
): Promise<void> {
  const supabase = getSupabaseClient();
  const table = await resolveUsersTable();

  const { error } = await withTimeout(
    supabase
      .from(table)
      .update({ rol: newRole })
      .eq('id', userId),
    10000,
    `Actualización de rol de equipo en ${table}`
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: roleErr } = await withTimeout(
        supabase
          .from(table)
          .update({ role: newRole })
          .eq('id', userId),
        10000,
        `Actualización de rol (${table}.role)`
      );
      if (roleErr && isMissingColumnError(roleErr)) {
        const { error: tipoErr } = await withTimeout(
          supabase
            .from(table)
            .update({ tipo: newRole })
            .eq('id', userId),
          10000,
          `Actualización de rol (${table}.tipo)`
        );
        if (tipoErr) throw new Error(tipoErr.message);
        return;
      }
      if (roleErr) throw new Error(roleErr.message);
      return;
    }
    throw new Error(error.message);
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
  const { table, missing } = await resolveNotificationsTable();

  if (missing) {
    return { notifications: [], missingTable: true };
  }

  const { data, error } = await withTimeout(
    supabase.from(table).select('*').order('created_at', { ascending: false }).limit(60),
    10000,
    `Carga de comunicados en ${table}`
  );

  if (error) {
    if (isMissingTableError(error)) {
      return { notifications: [], missingTable: true };
    }
    const { data: fallbackData, error: fallbackError } = await withTimeout(
      supabase.from(table).select('*').limit(60),
      10000,
      `Carga de comunicados en ${table}`
    );
    if (fallbackError) {
      if (isMissingTableError(fallbackError)) {
        return { notifications: [], missingTable: true };
      }
      throw new Error(fallbackError.message);
    }
    return {
      notifications: ((fallbackData as RawRow[]) || []).map(normalizeNotification),
      missingTable: false,
    };
  }

  return {
    notifications: ((data as RawRow[]) || []).map(normalizeNotification),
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
  const { table } = await resolveNotificationsTable();

  // Strictly inserts into notifications table without modifying approval/user status
  const { data, error } = await withTimeout(
    supabase
      .from(table)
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
    `Envío de comunicado en ${table}`
  );

  if (error) {
    throw new Error(error.message);
  }

  return normalizeNotification(data as RawRow);
}
