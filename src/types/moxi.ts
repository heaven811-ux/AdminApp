export type TeamRole = 'admin' | 'coordinador' | 'moderador';
export type UserRole = TeamRole | 'conductor' | 'pasajero';

export type TrustTier = 'confiable' | 'moderado' | 'precaucion' | 'bloqueado';

export type VerificationStatus =
  | 'pendiente'
  | 'en_revision'
  | 'pendiente_con_permiso'
  | 'pendiente_sin_permiso'
  | 'aprobado'
  | 'rechazado';

export type ModuleId =
  | 'overview'
  | 'moderation'
  | 'approvals'
  | 'messaging'
  | 'team';

export type DocumentPhotoCategory =
  | 'perfil'
  | 'vehiculo'
  | 'licencia'
  | 'tarjeta_propiedad'
  | 'soat'
  | 'identidad'
  | 'otro';

export type KycDocumentSlotKey =
  | 'selfie'
  | 'cedula_frente'
  | 'cedula_reverso'
  | 'licencia_frente'
  | 'licencia_reverso'
  | 'tarjeta_propiedad'
  | 'soat'
  | 'placa'
  | 'vehiculo'
  | 'avatar'
  | 'otro';

export type DocumentPhotoStatus = 'pendiente' | 'aprobado' | 'rechazado';

export type VehicleCategory = 'moto' | 'carro' | 'taxi';
export type ModalityKey = 'pasajero' | VehicleCategory;
export type ModalityStatus =
  | 'habilitado'
  | 'pendiente'
  | 'deshabilitado'
  | 'no_registrado';

export interface UserDocumentPhoto {
  id: string;
  fieldKey: string;
  sourceTable: string;
  category: DocumentPhotoCategory;
  slotKey: KycDocumentSlotKey;
  label: string;
  subtitle: string;
  url: string;
  rawPath: string;
  estado: DocumentPhotoStatus;
  motivo_rechazo?: string | null;
  vehicleCategory?: VehicleCategory;
  vehicleRowId?: string;
}

export interface DriverVehicleRecord {
  id: string;
  filterColumn: string;
  filterValue: string;
  categoria: VehicleCategory;
  tipoLabel: string;
  placa: string;
  marca: string;
  modelo: string;
  color: string;
  anio: string;
  estado_verificacion: VerificationStatus;
  motivo_rechazo: string | null;
  placa_url: string | null;
  tarjeta_propiedad_url: string | null;
  soat_url: string | null;
  soat_vencimiento?: string | null;
  tecnomecanica_vencimiento?: string | null;
  licencia_url?: string | null;
  vehiculo_url: string | null;
  documentos: UserDocumentPhoto[];
  rawRow: Record<string, unknown>;
}

export interface MoxiUser {
  id: string;
  id_column: string;
  has_vehiculo_doc: boolean;
  vehiculo_doc_filter_column: string | null;
  vehiculo_doc_filter_value: string | null;
  nombre: string;
  email: string;
  telefono: string;
  telefono_otp_verificado: boolean;
  numero_cedula: string;
  ciudad: string;
  contacto_emergencia_nombre: string;
  contacto_emergencia_telefono: string;
  terminos_ley_1581_aceptados: boolean;
  terminos_ley_1581_fecha: string | null;
  rol: UserRole;
  calificacion: number;
  bloqueado: boolean;
  disponible: boolean;
  latitud: number | null;
  longitud: number | null;
  estado_verificacion: VerificationStatus;
  motivo_rechazo: string | null;
  vehiculo_marca: string;
  vehiculo_modelo: string;
  vehiculo_placa: string;
  placas_registradas?: string[];
  vehiculo_color: string;
  vehiculo_tipo: string;
  vehiculo_anio: string;
  vehiculos_registrados?: DriverVehicleRecord[];
  avatar_url: string | null;
  selfie_url: string | null;
  licencia_url: string | null;
  licencia_reverso_url: string | null;
  licencia_vencimiento: string | null;
  soat_url: string | null;
  soat_vencimiento?: string | null;
  tecnomecanica_vencimiento?: string | null;
  pasajero_habilitado?: boolean | null;
  tarjeta_propiedad_url: string | null;
  placa_url: string | null;
  vehiculo_url: string | null;
  cedula_url: string | null;
  cedula_reverso_url: string | null;
  documentos_galeria: UserDocumentPhoto[];
  total_viajes: number;
  created_at: string;
  raw_usuario: Record<string, unknown>;
  raw_vehiculo_doc: Record<string, unknown> | null;
  raw_vehiculo_docs?: Record<string, unknown>[];
}

export interface UserDetailsUpdatePayload {
  nombre: string;
  email: string;
  telefono: string;
  numero_cedula?: string;
  ciudad?: string;
  contacto_emergencia_nombre?: string;
  contacto_emergencia_telefono?: string;
  rol: UserRole;
  calificacion: number;
  bloqueado: boolean;
  estado_verificacion: VerificationStatus;
  motivo_rechazo: string | null;
  vehiculo_marca: string;
  vehiculo_modelo: string;
  vehiculo_placa: string;
  vehiculo_color: string;
  vehiculo_tipo: string;
  vehiculo_anio: string;
  avatar_url: string | null;
  selfie_url: string | null;
  licencia_url: string | null;
  licencia_reverso_url: string | null;
  licencia_vencimiento?: string | null;
  soat_url: string | null;
  tarjeta_propiedad_url: string | null;
  placa_url?: string | null;
  vehiculo_url: string | null;
  cedula_url: string | null;
  cedula_reverso_url?: string | null;
}

export interface MoxiTrip {
  id: string;
  estado: string;
  origen_texto: string;
  destino_texto: string;
  origen_lat: number | null;
  origen_lng: number | null;
  destino_lat: number | null;
  destino_lng: number | null;
  conductor_id: string | null;
  pasajero_id: string | null;
  conductor_nombre: string;
  pasajero_nombre: string;
  vehiculo_placa: string;
  tarifa: number | null;
  created_at: string;
}

export type MessagePriority = 'informativo' | 'importante' | 'urgente';
export type MessageScope = 'masivo' | 'directo';
export type BroadcastAudience = 'todos' | 'conductores' | 'pasajeros';

export interface MoxiNotification {
  id: string;
  titulo: string;
  mensaje: string;
  tipo: MessageScope;
  audiencia: string;
  destinatario_id: string | null;
  destinatario_nombre: string | null;
  prioridad: MessagePriority;
  enviado_por: string;
  created_at: string;
}

export interface TrustTierMeta {
  tier: TrustTier;
  label: string;
  rangeLabel: string;
  dotColor: string;
  textColor: string;
  borderColor: string;
  surfaceBg: string;
}

export function getTrustTier(calificacion: number, bloqueado: boolean): TrustTierMeta {
  const score = Number.isFinite(calificacion) ? calificacion : 5.0;

  if (bloqueado || score <= 1.4) {
    return {
      tier: 'bloqueado',
      label: 'Bloqueado',
      rangeLabel: '≤ 1.4 ★',
      dotColor: 'bg-red-500',
      textColor: 'text-red-400',
      borderColor: 'border-red-500/30',
      surfaceBg: 'bg-red-500/10',
    };
  }

  if (score >= 4.5) {
    return {
      tier: 'confiable',
      label: 'Confiable',
      rangeLabel: '4.5 – 5.0 ★',
      dotColor: 'bg-emerald-500',
      textColor: 'text-emerald-400',
      borderColor: 'border-emerald-500/30',
      surfaceBg: 'bg-emerald-500/10',
    };
  }

  if (score >= 3.5) {
    return {
      tier: 'moderado',
      label: 'Moderado',
      rangeLabel: '3.5 – 4.4 ★',
      dotColor: 'bg-[#FACC15]',
      textColor: 'text-[#FACC15]',
      borderColor: 'border-[#FACC15]/30',
      surfaceBg: 'bg-[#FACC15]/10',
    };
  }

  return {
    tier: 'precaucion',
    label: 'Precaución',
    rangeLabel: '1.5 – 3.4 ★',
    dotColor: 'bg-orange-500',
    textColor: 'text-orange-400',
    borderColor: 'border-orange-500/30',
    surfaceBg: 'bg-orange-500/10',
  };
}

export function isTeamRole(role: string | undefined | null): role is TeamRole {
  const normalized = (role || '').toLowerCase().trim();
  return normalized === 'admin' || normalized === 'coordinador' || normalized === 'moderador';
}

export function isUserDriverCandidate(user: MoxiUser): boolean {
  if (user.rol === 'conductor') return true;
  if (user.has_vehiculo_doc) return true;
  if (user.raw_vehiculo_doc && Object.keys(user.raw_vehiculo_doc).length > 0) {
    return true;
  }
  if (user.vehiculo_placa && user.vehiculo_placa.trim() !== '' && user.vehiculo_placa !== 'Sin placa') {
    return true;
  }
  if (user.vehiculo_marca.trim().length > 0) return true;
  if (user.vehiculo_modelo.trim().length > 0) return true;
  if (user.vehiculo_tipo.trim().length > 0) return true;
  if (
    Boolean(
      user.licencia_url ||
        user.licencia_reverso_url ||
        user.soat_url ||
        user.tarjeta_propiedad_url ||
        user.placa_url ||
        user.vehiculo_url
    )
  ) {
    return true;
  }
  return user.documentos_galeria.some(
    (doc) =>
      doc.sourceTable === 'vehiculos_documentos' ||
      doc.category === 'licencia' ||
      doc.category === 'soat' ||
      doc.category === 'tarjeta_propiedad' ||
      doc.category === 'vehiculo'
  );
}

export function formatRoleLabel(role: UserRole): string {
  switch (role) {
    case 'admin':
      return 'Administrador';
    case 'coordinador':
      return 'Coordinador';
    case 'moderador':
      return 'Moderador';
    case 'conductor':
      return 'Conductor';
    case 'pasajero':
      return 'Pasajero';
    default:
      return role;
  }
}
