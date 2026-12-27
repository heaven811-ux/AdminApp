import { getSupabaseClient, withTimeout } from './supabase';
import type {
  MoxiNotification,
  MoxiTrip,
  MoxiUser,
  UserRole,
  VerificationStatus,
} from '../types/moxi';

type RawRow = Record<string, unknown>;

export const PRIMARY_ADMIN_EMAIL = 'heaven811@gmail.com';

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

function extractAuthorizedRole(row: RawRow, authEmail?: string | null): UserRole {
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
    row.cargo,
    row.perfil,
  ];

  for (const candidate of candidates) {
    const parsed = normalizeRoleString(candidate);
    if (parsed && (parsed === 'admin' || parsed === 'coordinador' || parsed === 'moderador')) {
      return parsed;
    }
  }

  for (const candidate of candidates) {
    const parsed = normalizeRoleString(candidate);
    if (parsed) return parsed;
  }

  return 'pasajero';
}

function normalizeVerification(row: RawRow): VerificationStatus {
  const raw = asString(
    row.estado_verificacion ?? row.verification_status ?? row.estado_documentos,
    ''
  )
    .toLowerCase()
    .trim();

  if (raw === 'aprobado' || raw === 'approved' || raw === 'verificado') return 'aprobado';
  if (raw === 'rechazado' || raw === 'rejected') return 'rechazado';
  if (raw === 'en_revision' || raw === 'in_review') return 'en_revision';
  if (raw === 'pendiente' || raw === 'pending') return 'pendiente';
  if (row.verificado === true || row.verified === true) return 'aprobado';
  return 'pendiente';
}

export function normalizeMoxiUser(row: RawRow, authEmail?: string | null): MoxiUser {
  const calificacion = asNumber(
    row.calificacion ?? row.rating ?? row.puntuacion ?? row.score,
    5.0
  );
  const bloqueado = Boolean(row.bloqueado ?? row.is_blocked ?? row.blocked ?? false);

  return {
    id: asString(row.id ?? row.user_id),
    nombre: asString(
      row.nombre ?? row.full_name ?? row.name,
      isPrimaryAdminEmail(authEmail) ? 'Administrador Principal' : 'Usuario Moxi'
    ),
    email: asString(row.email ?? row.correo, authEmail || ''),
    telefono: asString(row.telefono ?? row.phone ?? row.celular, 'No registrado'),
    rol: extractAuthorizedRole(row, authEmail),
    calificacion,
    bloqueado,
    disponible: Boolean(
      row.disponible ?? row.en_linea ?? row.online ?? row.is_online ?? false
    ),
    latitud: asNullableNumber(row.latitud ?? row.lat ?? row.ubicacion_lat),
    longitud: asNullableNumber(row.longitud ?? row.lng ?? row.lon ?? row.ubicacion_lng),
    estado_verificacion: normalizeVerification(row),
    motivo_rechazo: asNullableString(row.motivo_rechazo ?? row.rejection_reason),
    vehiculo_marca: asString(row.vehiculo_marca ?? row.marca_vehiculo ?? row.vehicle_make, ''),
    vehiculo_modelo: asString(
      row.vehiculo_modelo ?? row.modelo_vehiculo ?? row.vehicle_model,
      ''
    ),
    vehiculo_placa: asString(
      row.vehiculo_placa ?? row.placa ?? row.license_plate,
      'Sin placa'
    ),
    vehiculo_color: asString(row.vehiculo_color ?? row.color_vehiculo ?? row.vehicle_color, ''),
    licencia_url: asNullableString(
      row.licencia_url ?? row.foto_licencia ?? row.license_url
    ),
    soat_url: asNullableString(row.soat_url ?? row.foto_soat),
    tarjeta_propiedad_url: asNullableString(
      row.tarjeta_propiedad_url ?? row.foto_tarjeta_propiedad ?? row.ownership_card_url
    ),
    vehiculo_url: asNullableString(
      row.vehiculo_url ?? row.foto_vehiculo ?? row.vehicle_photo_url
    ),
    total_viajes: asNumber(row.total_viajes ?? row.viajes_completados ?? row.trips_count, 0),
    created_at: asString(row.created_at ?? row.creado_en, new Date().toISOString()),
  };
}

export function normalizeMoxiTrip(row: RawRow): MoxiTrip {
  return {
    id: asString(row.id),
    estado: asString(row.estado ?? row.status, 'en_curso').toLowerCase(),
    origen_texto: asString(
      row.origen_texto ?? row.origen ?? row.origin_address ?? row.pickup_address,
      'Punto de recogida'
    ),
    destino_texto: asString(
      row.destino_texto ?? row.destino ?? row.destination_address ?? row.dropoff_address,
      'Destino asignado'
    ),
    origen_lat: asNullableNumber(row.origen_lat ?? row.pickup_lat ?? row.lat_origen),
    origen_lng: asNullableNumber(row.origen_lng ?? row.pickup_lng ?? row.lng_origen),
    destino_lat: asNullableNumber(row.destino_lat ?? row.dropoff_lat ?? row.lat_destino),
    destino_lng: asNullableNumber(row.destino_lng ?? row.dropoff_lng ?? row.lng_destino),
    conductor_id: asNullableString(row.conductor_id ?? row.driver_id),
    pasajero_id: asNullableString(row.pasajero_id ?? row.passenger_id),
    conductor_nombre: asString(
      row.conductor_nombre ?? row.driver_name,
      'Conductor asignado'
    ),
    pasajero_nombre: asString(
      row.pasajero_nombre ?? row.passenger_name,
      'Pasajero'
    ),
    vehiculo_placa: asString(row.vehiculo_placa ?? row.placa, '—'),
    tarifa: asNullableNumber(row.tarifa ?? row.precio ?? row.fare),
    created_at: asString(row.created_at ?? row.creado_en, new Date().toISOString()),
  };
}

export function normalizeNotification(row: RawRow): MoxiNotification {
  return {
    id: asString(row.id),
    titulo: asString(row.titulo ?? row.title ?? row.asunto, 'Comunicado Moxi'),
    mensaje: asString(row.mensaje ?? row.message ?? row.contenido ?? row.body, ''),
    tipo: (asString(row.tipo ?? row.type, 'masivo') === 'directo'
      ? 'directo'
      : 'masivo'),
    audiencia: asString(row.audiencia ?? row.audience ?? row.target, 'todos'),
    destinatario_id: asNullableString(row.destinatario_id ?? row.recipient_id ?? row.user_id),
    destinatario_nombre: asNullableString(row.destinatario_nombre ?? row.recipient_name),
    prioridad: (() => {
      const p = asString(row.prioridad ?? row.priority, 'informativo').toLowerCase();
      if (p === 'urgente' || p === 'urgent') return 'urgente';
      if (p === 'importante' || p === 'important') return 'importante';
      return 'informativo';
    })(),
    enviado_por: asString(row.enviado_por ?? row.sender_email ?? row.sent_by, 'Centro de Control'),
    created_at: asString(row.created_at ?? row.creado_en, new Date().toISOString()),
  };
}

export async function getActiveUserTableName(): Promise<'usuarios'> {
  return 'usuarios';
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
    // 1. Lookup by id in usuarios
    const { data: byId, error: byIdError } = await withTimeout(
      supabase.from('usuarios').select('*').eq('id', userId).limit(1).maybeSingle(),
      10000,
      'Consulta de perfil por id en usuarios'
    );

    if (byIdError && !isMissingTableError(byIdError)) {
      throw new Error(byIdError.message);
    }

    if (byId) {
      return normalizeMoxiUser(byId as RawRow, cleanEmail);
    }

    // 2. Lookup by email case-insensitively (.ilike) in usuarios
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

  const { data, error } = await withTimeout(
    supabase.from('usuarios').select('*').order('created_at', { ascending: false }),
    10000,
    'Carga de usuarios'
  );

  if (error) {
    const { data: fallbackData, error: fallbackError } = await withTimeout(
      supabase.from('usuarios').select('*'),
      10000,
      'Carga de usuarios'
    );
    if (fallbackError) {
      throw new Error(fallbackError.message);
    }
    return ((fallbackData as RawRow[]) || []).map((row) => normalizeMoxiUser(row));
  }

  return ((data as RawRow[]) || []).map((row) => normalizeMoxiUser(row));
}

export async function fetchAllTrips(): Promise<{ trips: MoxiTrip[]; missingTable: boolean }> {
  const supabase = getSupabaseClient();

  const { data, error } = await withTimeout(
    supabase.from('viajes').select('*').order('created_at', { ascending: false }).limit(150),
    10000,
    'Carga de viajes en curso'
  );

  if (error) {
    if (isMissingTableError(error)) {
      return { trips: [], missingTable: true };
    }
    const { data: fallbackData, error: fallbackError } = await withTimeout(
      supabase.from('viajes').select('*').limit(150),
      10000,
      'Carga de viajes en curso'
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
        throw new Error(altError.message);
      }
      return;
    }
    throw new Error(error.message);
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

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: altError } = await withTimeout(
        supabase
          .from('usuarios')
          .update({
            verificado: true,
          })
          .eq('id', driverId),
        10000,
        'Aprobación de conductor (verificado)'
      );
      if (altError) throw new Error(altError.message);
      return;
    }
    throw new Error(error.message);
  }
}

export async function rejectDriverAccount(driverId: string, reason: string): Promise<void> {
  const supabase = getSupabaseClient();

  const { error } = await withTimeout(
    supabase
      .from('usuarios')
      .update({
        estado_verificacion: 'rechazado',
        motivo_rechazo: reason.trim(),
      })
      .eq('id', driverId),
    10000,
    'Rechazo de documentos del conductor en usuarios'
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: altError } = await withTimeout(
        supabase
          .from('usuarios')
          .update({
            verificado: false,
            motivo_rechazo: reason.trim(),
          })
          .eq('id', driverId),
        10000,
        'Rechazo de documentos del conductor (alterno)'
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

  const { error } = await withTimeout(
    supabase
      .from('usuarios')
      .update({ rol: newRole })
      .eq('id', userId),
    10000,
    'Actualización de rol de equipo en usuarios'
  );

  if (error) {
    if (isMissingColumnError(error)) {
      const { error: roleErr } = await withTimeout(
        supabase
          .from('usuarios')
          .update({ role: newRole })
          .eq('id', userId),
        10000,
        'Actualización de rol de equipo (role)'
      );
      if (roleErr && isMissingColumnError(roleErr)) {
        const { error: tipoErr } = await withTimeout(
          supabase
            .from('usuarios')
            .update({ tipo: newRole })
            .eq('id', userId),
          10000,
          'Actualización de rol de equipo (tipo)'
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

  const { data, error } = await withTimeout(
    supabase.from('notificaciones').select('*').order('created_at', { ascending: false }).limit(60),
    10000,
    'Carga de comunicados en notificaciones'
  );

  if (error) {
    if (isMissingTableError(error)) {
      return { notifications: [], missingTable: true };
    }
    const { data: fallbackData, error: fallbackError } = await withTimeout(
      supabase.from('notificaciones').select('*').limit(60),
      10000,
      'Carga de comunicados en notificaciones'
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
    throw new Error(error.message);
  }

  return normalizeNotification(data as RawRow);
}
