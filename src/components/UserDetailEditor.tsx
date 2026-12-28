import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Save, X } from 'lucide-react';
import { isProtectedSuperAdminAccount } from '../lib/moxiService';
import type {
  MoxiUser,
  UserDetailsUpdatePayload,
  UserRole,
  VerificationStatus,
} from '../types/moxi';

interface UserDetailEditorProps {
  user: MoxiUser;
  currentUser?: MoxiUser | null;
  saving: boolean;
  onSave: (payload: UserDetailsUpdatePayload) => Promise<void>;
  onCancel: () => void;
}

export const UserDetailEditor: React.FC<UserDetailEditorProps> = ({
  user,
  currentUser = null,
  saving,
  onSave,
  onCancel,
}) => {
  const isTargetSuperAdmin = isProtectedSuperAdminAccount(user);
  const isSelf = Boolean(currentUser && currentUser.id === user.id);
  const canToggleBlock = !isTargetSuperAdmin || isSelf;
  const [nombre, setNombre] = useState(user.nombre);
  const [email, setEmail] = useState(user.email);
  const [telefono, setTelefono] = useState(
    user.telefono === 'No registrado' ? '' : user.telefono
  );
  const [numeroCedula, setNumeroCedula] = useState(user.numero_cedula || '');
  const [ciudad, setCiudad] = useState(user.ciudad || '');
  const [emergenciaNombre, setEmergenciaNombre] = useState(
    user.contacto_emergencia_nombre || ''
  );
  const [emergenciaTelefono, setEmergenciaTelefono] = useState(
    user.contacto_emergencia_telefono || ''
  );
  const [rol, setRol] = useState<UserRole>(user.rol);
  const [calificacion, setCalificacion] = useState(String(user.calificacion));
  const [bloqueado, setBloqueado] = useState(user.bloqueado);
  const [estadoVerificacion, setEstadoVerificacion] =
    useState<VerificationStatus>(user.estado_verificacion);
  const [motivoRechazo, setMotivoRechazo] = useState(user.motivo_rechazo || '');

  const [vehiculoMarca, setVehiculoMarca] = useState(user.vehiculo_marca);
  const [vehiculoModelo, setVehiculoModelo] = useState(user.vehiculo_modelo);
  const [vehiculoPlaca, setVehiculoPlaca] = useState(
    user.vehiculo_placa === 'Sin placa' ? '' : user.vehiculo_placa
  );
  const [vehiculoColor, setVehiculoColor] = useState(user.vehiculo_color);
  const [vehiculoTipo, setVehiculoTipo] = useState(user.vehiculo_tipo);
  const [vehiculoAnio, setVehiculoAnio] = useState(user.vehiculo_anio);

  const [avatarUrl, setAvatarUrl] = useState(user.avatar_url || '');
  const [selfieUrl, setSelfieUrl] = useState(user.selfie_url || '');
  const [vehiculoUrl, setVehiculoUrl] = useState(user.vehiculo_url || '');
  const [licenciaUrl, setLicenciaUrl] = useState(user.licencia_url || '');
  const [licenciaReversoUrl, setLicenciaReversoUrl] = useState(
    user.licencia_reverso_url || ''
  );
  const [tarjetaUrl, setTarjetaUrl] = useState(
    user.tarjeta_propiedad_url || ''
  );
  const [soatUrl, setSoatUrl] = useState(user.soat_url || '');
  const [placaUrl, setPlacaUrl] = useState(user.placa_url || '');
  const [licenciaVencimiento, setLicenciaVencimiento] = useState(
    user.licencia_vencimiento || ''
  );
  const [cedulaUrl, setCedulaUrl] = useState(user.cedula_url || '');
  const [cedulaReversoUrl, setCedulaReversoUrl] = useState(
    user.cedula_reverso_url || ''
  );

  useEffect(() => {
    setNombre(user.nombre);
    setEmail(user.email);
    setTelefono(user.telefono === 'No registrado' ? '' : user.telefono);
    setNumeroCedula(user.numero_cedula || '');
    setCiudad(user.ciudad || '');
    setEmergenciaNombre(user.contacto_emergencia_nombre || '');
    setEmergenciaTelefono(user.contacto_emergencia_telefono || '');
    setRol(user.rol);
    setCalificacion(String(user.calificacion));
    setBloqueado(user.bloqueado);
    setEstadoVerificacion(user.estado_verificacion);
    setMotivoRechazo(user.motivo_rechazo || '');
    setVehiculoMarca(user.vehiculo_marca);
    setVehiculoModelo(user.vehiculo_modelo);
    setVehiculoPlaca(
      user.vehiculo_placa === 'Sin placa' ? '' : user.vehiculo_placa
    );
    setVehiculoColor(user.vehiculo_color);
    setVehiculoTipo(user.vehiculo_tipo);
    setVehiculoAnio(user.vehiculo_anio);
    setAvatarUrl(user.avatar_url || '');
    setSelfieUrl(user.selfie_url || '');
    setVehiculoUrl(user.vehiculo_url || '');
    setLicenciaUrl(user.licencia_url || '');
    setLicenciaReversoUrl(user.licencia_reverso_url || '');
    setTarjetaUrl(user.tarjeta_propiedad_url || '');
    setSoatUrl(user.soat_url || '');
    setPlacaUrl(user.placa_url || '');
    setLicenciaVencimiento(user.licencia_vencimiento || '');
    setCedulaUrl(user.cedula_url || '');
    setCedulaReversoUrl(user.cedula_reverso_url || '');
  }, [user]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedScore = Number(calificacion.replace(',', '.'));
    const safeScore = Number.isFinite(parsedScore)
      ? Math.min(5, Math.max(0, parsedScore))
      : user.calificacion;

    const cleanOrNull = (val: string) => {
      const t = val.trim();
      return t.length > 0 ? t : null;
    };

    await onSave({
      nombre: nombre.trim() || user.nombre,
      email: email.trim(),
      telefono: telefono.trim(),
      numero_cedula: numeroCedula.trim(),
      ciudad: ciudad.trim(),
      contacto_emergencia_nombre: emergenciaNombre.trim(),
      contacto_emergencia_telefono: emergenciaTelefono.trim(),
      rol,
      calificacion: Math.round(safeScore * 10) / 10,
      bloqueado,
      estado_verificacion: estadoVerificacion,
      motivo_rechazo: cleanOrNull(motivoRechazo),
      vehiculo_marca: vehiculoMarca.trim(),
      vehiculo_modelo: vehiculoModelo.trim(),
      vehiculo_placa: vehiculoPlaca.trim(),
      vehiculo_color: vehiculoColor.trim(),
      vehiculo_tipo: vehiculoTipo.trim(),
      vehiculo_anio: vehiculoAnio.trim(),
      avatar_url: cleanOrNull(avatarUrl),
      selfie_url: cleanOrNull(selfieUrl),
      licencia_url: cleanOrNull(licenciaUrl),
      licencia_reverso_url: cleanOrNull(licenciaReversoUrl),
      soat_url: cleanOrNull(soatUrl),
      tarjeta_propiedad_url: cleanOrNull(tarjetaUrl),
      vehiculo_url: cleanOrNull(vehiculoUrl),
      placa_url: cleanOrNull(placaUrl),
      licencia_vencimiento: cleanOrNull(licenciaVencimiento),
      cedula_url: cleanOrNull(cedulaUrl),
      cedula_reverso_url: cleanOrNull(cedulaReversoUrl),
    });
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="space-y-5 rounded-xl border border-[#FACC15]/35 bg-[#0B1120] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
        <div>
          <h4 className="text-sm font-semibold text-[#FACC15]">
            Editar datos y documentos del usuario
          </h4>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            Los cambios se guardan directamente en las columnas existentes de{' '}
            <span className="font-mono text-[#CBD5E1]">usuarios</span>
            {user.has_vehiculo_doc ? (
              <>
                {' '}
                y{' '}
                <span className="font-mono text-[#CBD5E1]">
                  vehiculos_documentos
                </span>
              </>
            ) : null}
            .
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#151E32] px-3 py-1.5 text-xs text-[#CBD5E1] hover:text-white cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
          Cancelar
        </button>
      </div>

      {/* Personal & Account Data */}
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">
          Información de la cuenta
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Nombre completo</span>
            <input
              type="text"
              value={nombre}
              onChange={(e) => setNombre(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Correo electrónico</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Teléfono</span>
            <input
              type="text"
              value={telefono}
              onChange={(e) => setTelefono(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#FACC15] font-medium">
              Número de Cédula / Documento de Identidad
            </span>
            <input
              type="text"
              value={numeroCedula}
              onChange={(e) => setNumeroCedula(e.target.value)}
              placeholder="Ej. 1094885123"
              className="w-full rounded-lg border border-[#FACC15]/40 bg-[#151E32] px-3 py-2 font-mono text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">
              Rol{isTargetSuperAdmin ? ' (Blindado)' : ''}
            </span>
            <select
              value={isTargetSuperAdmin ? 'admin' : rol}
              disabled={isTargetSuperAdmin}
              onChange={(e) => setRol(e.target.value as UserRole)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15] disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <option value="pasajero">Pasajero</option>
              <option value="conductor">Conductor</option>
              <option value="moderador">Moderador</option>
              <option value="coordinador">Coordinador</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Calificación (0.0 – 5.0 ★)</span>
            <input
              type="number"
              min="0"
              max="5"
              step="0.1"
              value={calificacion}
              onChange={(e) => setCalificacion(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Estado de verificación</span>
            <select
              value={estadoVerificacion}
              onChange={(e) =>
                setEstadoVerificacion(e.target.value as VerificationStatus)
              }
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            >
              <option value="pendiente">Pendiente</option>
              <option value="en_revision">En revisión</option>
              <option value="pendiente_con_permiso">
                Pendiente CON permiso para trabajar
              </option>
              <option value="pendiente_sin_permiso">
                Pendiente SIN permiso para trabajar
              </option>
              <option value="aprobado">Aprobado completo</option>
              <option value="rechazado">Rechazado</option>
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Ciudad</span>
            <input
              type="text"
              value={ciudad}
              onChange={(e) => setCiudad(e.target.value)}
              placeholder="Ej. Cali, Bogotá, Medellín"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Contacto de emergencia (Nombre)</span>
            <input
              type="text"
              value={emergenciaNombre}
              onChange={(e) => setEmergenciaNombre(e.target.value)}
              placeholder="Nombre completo"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Contacto de emergencia (Teléfono)</span>
            <input
              type="text"
              value={emergenciaTelefono}
              onChange={(e) => setEmergenciaTelefono(e.target.value)}
              placeholder="Ej. 3001234567"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto] items-center">
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">
              Motivo de rechazo / Observaciones
            </span>
            <input
              type="text"
              value={motivoRechazo}
              onChange={(e) => setMotivoRechazo(e.target.value)}
              placeholder="Opcional: nota interna o motivo de rechazo"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>

          <label
            className={`mt-4 inline-flex items-center gap-2.5 rounded-lg border border-white/10 bg-[#151E32] px-3.5 py-2.5 text-xs font-medium text-white ${
              canToggleBlock ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'
            }`}
            title={
              canToggleBlock
                ? undefined
                : 'Cuenta Principal Blindada (SUPER_ADMIN): otros usuarios no pueden bloquearla.'
            }
          >
            <input
              type="checkbox"
              checked={canToggleBlock ? bloqueado : false}
              disabled={!canToggleBlock}
              onChange={(e) => setBloqueado(e.target.checked)}
              className="h-4 w-4 accent-[#FACC15]"
            />
            {isTargetSuperAdmin && !isSelf
              ? 'Blindada (no bloqueable)'
              : 'Cuenta bloqueada'}
          </label>
        </div>
        {isTargetSuperAdmin && (
          <p className="rounded-lg border border-[#FACC15]/30 bg-[#FACC15]/10 px-3 py-2 text-[11px] text-[#FDE047]">
            Cuenta Principal Blindada (SUPER_ADMIN): el rol Administrador y el
            bloqueo/eliminación están protegidos, pero sí puedes cambiar el
            estado operativo de conductor y limpiar la nota de revisión.
          </p>
        )}
      </div>

      {/* Vehicle Info */}
      <div className="space-y-3 border-t border-white/10 pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">
          Datos del vehículo
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Marca</span>
            <input
              type="text"
              value={vehiculoMarca}
              onChange={(e) => setVehiculoMarca(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Modelo / Línea</span>
            <input
              type="text"
              value={vehiculoModelo}
              onChange={(e) => setVehiculoModelo(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Placa</span>
            <input
              type="text"
              value={vehiculoPlaca}
              onChange={(e) => setVehiculoPlaca(e.target.value.toUpperCase())}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-sm text-white uppercase outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Color</span>
            <input
              type="text"
              value={vehiculoColor}
              onChange={(e) => setVehiculoColor(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Tipo (Auto / Moto)</span>
            <input
              type="text"
              value={vehiculoTipo}
              onChange={(e) => setVehiculoTipo(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Año</span>
            <input
              type="text"
              value={vehiculoAnio}
              onChange={(e) => setVehiculoAnio(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-sm text-white outline-none focus:border-[#FACC15]"
            />
          </label>
        </div>
      </div>

      {/* Document & Photo URLs */}
      <div className="space-y-3 border-t border-white/10 pt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">
          Enlaces o rutas de Storage (kyc-documentos)
        </p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Foto de perfil (URL o ruta)</span>
            <input
              type="text"
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              placeholder="https://... o carpeta/archivo.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Selfie de verificación (URL o ruta)</span>
            <input
              type="text"
              value={selfieUrl}
              onChange={(e) => setSelfieUrl(e.target.value)}
              placeholder="https://... o carpeta/selfie.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Cédula frente (URL o ruta)</span>
            <input
              type="text"
              value={cedulaUrl}
              onChange={(e) => setCedulaUrl(e.target.value)}
              placeholder="https://... o carpeta/cedula_frente.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Cédula respaldo (URL o ruta)</span>
            <input
              type="text"
              value={cedulaReversoUrl}
              onChange={(e) => setCedulaReversoUrl(e.target.value)}
              placeholder="https://... o carpeta/cedula_reverso.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Licencia frente (URL o ruta)</span>
            <input
              type="text"
              value={licenciaUrl}
              onChange={(e) => setLicenciaUrl(e.target.value)}
              placeholder="https://... o carpeta/licencia_frente.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Licencia respaldo (URL o ruta)</span>
            <input
              type="text"
              value={licenciaReversoUrl}
              onChange={(e) => setLicenciaReversoUrl(e.target.value)}
              placeholder="https://... o carpeta/licencia_reverso.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Tarjeta de propiedad (URL o ruta)</span>
            <input
              type="text"
              value={tarjetaUrl}
              onChange={(e) => setTarjetaUrl(e.target.value)}
              placeholder="https://... o carpeta/tarjeta.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">SOAT / Seguro (URL o ruta)</span>
            <input
              type="text"
              value={soatUrl}
              onChange={(e) => setSoatUrl(e.target.value)}
              placeholder="https://... o carpeta/soat.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Foto de placa en vivo (URL o ruta)</span>
            <input
              type="text"
              value={placaUrl}
              onChange={(e) => setPlacaUrl(e.target.value)}
              placeholder="https://... o carpeta/placa.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Fecha de vencimiento de licencia</span>
            <input
              type="date"
              value={licenciaVencimiento}
              onChange={(e) => setLicenciaVencimiento(e.target.value)}
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#FACC15]"
            />
          </label>
          <label className="space-y-1 text-xs md:col-span-2">
            <span className="text-[#CBD5E1]">Foto del vehículo / moto (URL o ruta)</span>
            <input
              type="text"
              value={vehiculoUrl}
              onChange={(e) => setVehiculoUrl(e.target.value)}
              placeholder="https://... o carpeta/vehiculo.jpg"
              className="w-full rounded-lg border border-white/10 bg-[#151E32] px-3 py-2 font-mono text-xs text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
        <span className="inline-flex items-center gap-1.5 text-xs text-[#94A3B8]">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          ID: <span className="font-mono text-[#CBD5E1]">{user.id}</span>
        </span>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-lg border border-white/10 bg-[#151E32] px-4 py-2 text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-50 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-[#FACC15] px-5 py-2 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-60 cursor-pointer"
          >
            {saving ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Guardando cambios...
              </>
            ) : (
              <>
                <Save className="h-3.5 w-3.5" />
                Guardar cambios
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
};
