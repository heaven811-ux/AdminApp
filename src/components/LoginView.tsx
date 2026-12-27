import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { getSupabaseClient, isSupabaseConfigured, withTimeout } from '../lib/supabase';
import { fetchUserProfileByAuth } from '../lib/moxiService';
import { isTeamRole, type MoxiUser } from '../types/moxi';

interface LoginViewProps {
  externalError: string | null;
  onAuthenticated: (user: MoxiUser) => void;
}

type AuthMode = 'otp' | 'password';
type OtpStep = 'email' | 'code';

export const LoginView: React.FC<LoginViewProps> = ({
  externalError,
  onAuthenticated,
}) => {
  const [authMode, setAuthMode] = useState<AuthMode>('otp');
  const [otpStep, setOtpStep] = useState<OtpStep>('email');
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(externalError);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  const activeError = errorMessage || externalError;

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const switchMode = (mode: AuthMode) => {
    setAuthMode(mode);
    setErrorMessage(null);
    setInfoMessage(null);
    if (mode === 'password') {
      setOtpStep('email');
      setOtpCode('');
    }
  };

  const verifyTeamAuthorization = async (
    userId: string,
    userEmail?: string
  ): Promise<MoxiUser | null> => {
    const supabase = getSupabaseClient();
    const profile = await fetchUserProfileByAuth(userId, userEmail);

    if (!profile || !isTeamRole(profile.rol)) {
      await withTimeout(
        supabase.auth.signOut(),
        6000,
        'Cierre automático de sesión no autorizada'
      );
      setOtpStep('email');
      setOtpCode('');
      setErrorMessage('Acceso restringido solo para personal autorizado');
      return null;
    }

    return profile;
  };

  const handleSendOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    if (!isSupabaseConfigured) {
      setErrorMessage(
        'Configuración incompleta: define VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en el entorno del proyecto.'
      );
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      setErrorMessage('Ingresa un correo electrónico válido.');
      return;
    }

    setSubmitting(true);
    try {
      const supabase = getSupabaseClient();
      const { error } = await withTimeout(
        supabase.auth.signInWithOtp({
          email: normalizedEmail,
          options: {
            emailRedirectTo: window.location.origin,
          },
        }),
        10000,
        'Envío de código y enlace de acceso'
      );

      if (error) {
        throw new Error(error.message);
      }

      setEmail(normalizedEmail);
      setOtpStep('code');
      setResendCooldown(30);
      setInfoMessage(
        `Enviamos un código de verificación y un enlace de acceso a ${normalizedEmail}.`
      );
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'No se pudo enviar el código de verificación.';
      setErrorMessage(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    const token = otpCode.trim();
    if (!token) {
      setErrorMessage('Ingresa el código de verificación enviado a tu correo.');
      return;
    }

    setSubmitting(true);
    try {
      const supabase = getSupabaseClient();
      const { data: authData, error: verifyError } = await withTimeout(
        supabase.auth.verifyOtp({
          email: email.trim(),
          token,
          type: 'email',
        }),
        10000,
        'Verificación de código OTP'
      );

      if (verifyError) {
        const lower = verifyError.message.toLowerCase();
        if (lower.includes('expired') || lower.includes('invalid')) {
          throw new Error(
            'El código es inválido o expiró. Solicita un nuevo código e intenta otra vez.'
          );
        }
        throw new Error(verifyError.message);
      }

      if (!authData.user) {
        throw new Error('No se recibió sesión de usuario desde Supabase.');
      }

      const authorizedProfile = await verifyTeamAuthorization(
        authData.user.id,
        authData.user.email
      );
      if (authorizedProfile) {
        onAuthenticated(authorizedProfile);
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Error inesperado al verificar el código.';
      setErrorMessage(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);

    if (!isSupabaseConfigured) {
      setErrorMessage(
        'Configuración incompleta: define VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY en el entorno del proyecto.'
      );
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !password) {
      setErrorMessage('Ingresa tu correo electrónico y contraseña.');
      return;
    }

    setSubmitting(true);
    try {
      const supabase = getSupabaseClient();
      const { data: authData, error: authError } = await withTimeout(
        supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password,
        }),
        10000,
        'Autenticación con correo y contraseña'
      );

      if (authError) {
        if (authError.message.toLowerCase().includes('invalid login')) {
          throw new Error('Correo o contraseña incorrectos.');
        }
        throw new Error(authError.message);
      }

      if (!authData.user) {
        throw new Error('No se recibió sesión de usuario desde Supabase.');
      }

      const authorizedProfile = await verifyTeamAuthorization(
        authData.user.id,
        authData.user.email
      );
      if (authorizedProfile) {
        onAuthenticated(authorizedProfile);
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Error inesperado al iniciar sesión.';
      setErrorMessage(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleBackToEmail = () => {
    setOtpStep('email');
    setOtpCode('');
    setErrorMessage(null);
    setInfoMessage(null);
  };

  return (
    <div className="min-h-screen w-full bg-[#0B1120] text-[#F8FAFC] grid grid-cols-1 lg:grid-cols-[1.1fr_0.9fr]">
      {/* Left Visual & Identity Panel */}
      <div className="relative hidden lg:flex flex-col justify-between overflow-hidden border-r border-white/10 bg-[#0B1120] p-12">
        {!imageFailed ? (
          <img
            src="/src/assets/images/moxi_control_aerial_1798353414462.jpg"
            alt="Red vial nocturna de operaciones Moxi"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="absolute inset-0 h-full w-full object-cover opacity-55"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-[#0B1120] via-[#151E32] to-[#0B1120]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0B1120] via-[#0B1120]/70 to-[#0B1120]/45" />

        <div className="relative z-10 flex items-center gap-3.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#FACC15] text-[#0B1120] shadow-lg shadow-[#FACC15]/15">
            <svg
              viewBox="0 0 24 24"
              className="h-6 w-6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 17V7l8 6 8-6v10" />
            </svg>
          </div>
          <div>
            <span className="block text-xl font-bold tracking-tight text-white">
              Moxi
            </span>
            <span className="block text-xs font-medium text-[#94A3B8]">
              Centro de Control Operativo
            </span>
          </div>
        </div>

        <div className="relative z-10 max-w-xl space-y-6">
          <h1 className="text-4xl font-bold tracking-tight text-white leading-[1.15] [text-wrap:balance]">
            Supervisión de flota, moderación y verificación en tiempo real.
          </h1>
          <p className="text-base text-[#CBD5E1] leading-relaxed">
            Consola de escritorio diseñada para el equipo operativo de Moxi.
            Gestiona viajes activos, semáforo de confiabilidad, documentos de
            conductores y comunicados desde un entorno unificado.
          </p>

          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-white/15">
            <div>
              <p className="text-xs text-[#94A3B8]">Despacho en vivo</p>
              <p className="mt-1 text-sm font-semibold text-white">
                Mapa y flota activa
              </p>
            </div>
            <div>
              <p className="text-xs text-[#94A3B8]">Control de calidad</p>
              <p className="mt-1 text-sm font-semibold text-white">
                Semáforo y desbloqueo
              </p>
            </div>
            <div>
              <p className="text-xs text-[#94A3B8]">Verificación documental</p>
              <p className="mt-1 text-sm font-semibold text-white">
                Licencia, SOAT y vehículo
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Right Authentication Panel */}
      <div className="flex flex-col items-center justify-center px-6 py-12 sm:px-12">
        <div className="w-full max-w-md space-y-8">
          <div className="lg:hidden flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#FACC15] text-[#0B1120]">
              <svg
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M4 17V7l8 6 8-6v10" />
              </svg>
            </div>
            <div>
              <span className="block text-lg font-bold text-white">Moxi</span>
              <span className="block text-xs text-[#94A3B8]">
                Centro de Control
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#151E32] p-8 shadow-2xl">
            <div className="space-y-2">
              <h2 className="text-2xl font-bold tracking-tight text-white">
                Acceso de Personal
              </h2>
              <p className="text-sm text-[#94A3B8]">
                Uso exclusivo para Administradores, Coordinadores y Moderadores
                autorizados.
              </p>
            </div>

            {/* Dual Mode Tabs */}
            <div
              role="tablist"
              aria-label="Método de inicio de sesión"
              className="mt-6 grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-[#0B1120] p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'otp'}
                onClick={() => switchMode('otp')}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  authMode === 'otp'
                    ? 'bg-[#FACC15] text-[#0B1120]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Mail className="h-3.5 w-3.5" />
                Código al correo
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={authMode === 'password'}
                onClick={() => switchMode('password')}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                  authMode === 'password'
                    ? 'bg-[#FACC15] text-[#0B1120]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Lock className="h-3.5 w-3.5" />
                Con contraseña
              </button>
            </div>

            {!isSupabaseConfigured && (
              <div className="mt-5 flex items-start gap-3 rounded-xl border border-[#FACC15]/30 bg-[#FACC15]/10 p-4 text-sm text-[#FEF08A]">
                <AlertTriangle className="h-5 w-5 shrink-0 text-[#FACC15] mt-0.5" />
                <div>
                  <p className="font-semibold text-[#FACC15]">
                    Variables de Supabase pendientes
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">
                    Configura <code className="text-white">VITE_SUPABASE_URL</code>{' '}
                    y <code className="text-white">VITE_SUPABASE_ANON_KEY</code>{' '}
                    para conectar la autenticación y tablas de Moxi.
                  </p>
                </div>
              </div>
            )}

            {activeError && (
              <div
                role="alert"
                className="mt-5 flex items-start gap-3 rounded-xl border border-red-500/35 bg-red-500/10 p-4 text-sm text-red-200"
              >
                <ShieldAlert className="h-5 w-5 shrink-0 text-red-400 mt-0.5" />
                <div>
                  <p className="font-semibold text-red-300">{activeError}</p>
                  {activeError ===
                    'Acceso restringido solo para personal autorizado' && (
                    <p className="mt-1 text-xs text-red-200/80">
                      Tu sesión fue cerrada automáticamente. Las cuentas de
                      pasajero o conductor no tienen acceso al Centro de Control.
                    </p>
                  )}
                </div>
              </div>
            )}

            {infoMessage && !activeError && (
              <div
                role="status"
                className="mt-5 flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-sm text-emerald-200"
              >
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400 mt-0.5" />
                <div className="text-xs leading-relaxed">
                  <p className="font-semibold text-emerald-300">{infoMessage}</p>
                  <p className="mt-1 text-emerald-200/80">
                    Puedes ingresar el código recibido o hacer clic en el enlace
                    del correo para entrar automáticamente.
                  </p>
                </div>
              </div>
            )}

            {authMode === 'otp' ? (
              otpStep === 'email' ? (
                <form onSubmit={handleSendOtp} className="mt-5 space-y-5">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="login-email-otp"
                      className="block text-xs font-medium text-[#CBD5E1]"
                    >
                      Correo electrónico (sin contraseña)
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                      <input
                        id="login-email-otp"
                        type="email"
                        autoComplete="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="coordinador@moxi.app"
                        className="w-full rounded-xl border border-white/10 bg-[#0B1120] py-2.5 pl-10 pr-4 text-sm text-white placeholder-[#64748B] outline-none transition focus:border-[#FACC15] focus:ring-1 focus:ring-[#FACC15]"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#FACC15] px-5 py-3 text-sm font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Enviando código y enlace...
                      </>
                    ) : (
                      'Enviar código al correo'
                    )}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="mt-5 space-y-5">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="login-otp"
                      className="block text-xs font-medium text-[#CBD5E1]"
                    >
                      Código de verificación
                    </label>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                      <input
                        id="login-otp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        required
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder="Ej. 123456"
                        className="w-full rounded-xl border border-white/10 bg-[#0B1120] py-2.5 pl-10 pr-4 font-mono text-sm tracking-widest text-white placeholder-[#64748B] outline-none transition focus:border-[#FACC15] focus:ring-1 focus:ring-[#FACC15]"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#FACC15] px-5 py-3 text-sm font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Verificando acceso y rol...
                      </>
                    ) : (
                      'Verificar código e ingresar'
                    )}
                  </button>

                  <div className="flex items-center justify-between pt-2 text-xs">
                    <button
                      type="button"
                      onClick={handleBackToEmail}
                      disabled={submitting}
                      className="inline-flex items-center gap-1.5 text-[#94A3B8] hover:text-white transition-colors cursor-pointer"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Cambiar correo
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleSendOtp()}
                      disabled={submitting || resendCooldown > 0}
                      className="inline-flex items-center gap-1.5 text-[#FACC15] hover:text-[#FDE047] disabled:text-[#64748B] disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {resendCooldown > 0
                        ? `Reenviar en ${resendCooldown}s`
                        : 'Reenviar código'}
                    </button>
                  </div>
                </form>
              )
            ) : (
              <form onSubmit={handlePasswordSignIn} className="mt-5 space-y-5">
                <div className="space-y-1.5">
                  <label
                    htmlFor="login-email-password"
                    className="block text-xs font-medium text-[#CBD5E1]"
                  >
                    Correo electrónico
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="login-email-password"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="coordinador@moxi.app"
                      className="w-full rounded-xl border border-white/10 bg-[#0B1120] py-2.5 pl-10 pr-4 text-sm text-white placeholder-[#64748B] outline-none transition focus:border-[#FACC15] focus:ring-1 focus:ring-[#FACC15]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-medium text-[#CBD5E1]"
                  >
                    Contraseña
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      className="w-full rounded-xl border border-white/10 bg-[#0B1120] py-2.5 pl-10 pr-11 text-sm text-white placeholder-[#64748B] outline-none transition focus:border-[#FACC15] focus:ring-1 focus:ring-[#FACC15]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword
                          ? 'Ocultar contraseña'
                          : 'Mostrar contraseña'
                      }
                      className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#64748B] hover:text-white transition-colors"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#FACC15] px-5 py-3 text-sm font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Verificando credenciales...
                    </>
                  ) : (
                    'Iniciar sesión con contraseña'
                  )}
                </button>
              </form>
            )}
          </div>

          <p className="text-center text-xs text-[#64748B]">
            Moxi Movilidad · Acceso auditado por control de roles Supabase
          </p>
        </div>
      </div>
    </div>
  );
};
