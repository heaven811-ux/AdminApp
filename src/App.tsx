import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { getSupabaseClient, isSupabaseConfigured, withTimeout } from './lib/supabase';
import {
  fetchAllTrips,
  fetchAllUsers,
  fetchOpenSupportTicketsCount,
  fetchUserProfileByAuth,
  getActiveSyncTables,
  normalizeMoxiTrip,
  normalizeMoxiUser,
} from './lib/moxiService';
import { LoginView } from './components/LoginView';
import { Sidebar } from './components/Sidebar';
import { OverviewMapModule } from './components/OverviewMapModule';
import { ModerationModule } from './components/ModerationModule';
import { DriverApprovalModule } from './components/DriverApprovalModule';
import { MessagingCenterModule } from './components/MessagingCenterModule';
import { TeamManagementModule } from './components/TeamManagementModule';
import {
  isTeamRole,
  type ModuleId,
  type MoxiTrip,
  type MoxiUser,
  type UserRole,
} from './types/moxi';

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<MoxiUser | null>(null);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const [activeModule, setActiveModule] = useState<ModuleId>('overview');

  const [users, setUsers] = useState<MoxiUser[]>([]);
  const [trips, setTrips] = useState<MoxiTrip[]>([]);
  const [openTicketsCount, setOpenTicketsCount] = useState(0);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  // Restore session & enforce role check on startup
  useEffect(() => {
    let mounted = true;

    const verifySession = async () => {
      if (!isSupabaseConfigured) {
        if (mounted) setAuthChecking(false);
        return;
      }

      try {
        const supabase = getSupabaseClient();
        const {
          data: { session },
          error,
        } = await withTimeout(
          supabase.auth.getSession(),
          8000,
          'Verificación de sesión inicial'
        );

        if (error) throw new Error(error.message);

        if (!session?.user) {
          if (mounted) setCurrentUser(null);
          return;
        }

        const profile = await fetchUserProfileByAuth(
          session.user.id,
          session.user.email
        );

        if (!profile || !isTeamRole(profile.rol)) {
          await withTimeout(
            supabase.auth.signOut(),
            6000,
            'Cierre de sesión sin permisos'
          );
          if (mounted) {
            setCurrentUser(null);
            setAuthError('Acceso restringido solo para personal autorizado');
          }
          return;
        }

        if (mounted) {
          setCurrentUser(profile);
          setAuthError(null);
        }
      } catch (err) {
        if (mounted) {
          setCurrentUser(null);
          setAuthError(
            err instanceof Error
              ? err.message
              : 'No se pudo verificar la sesión actual.'
          );
        }
      } finally {
        if (mounted) setAuthChecking(false);
      }
    };

    void verifySession();

    if (!isSupabaseConfigured) return;

    const supabase = getSupabaseClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' && mounted) {
        setRecoveryMode(true);
        setRecoveryError(null);
        return;
      }

      if (event === 'SIGNED_OUT' && mounted) {
        setCurrentUser(null);
        setRecoveryMode(false);
        setUsers([]);
        setTrips([]);
        setActiveModule('overview');
        return;
      }

      if (event === 'SIGNED_IN' && session?.user && mounted) {
        void (async () => {
          try {
            const profile = await fetchUserProfileByAuth(
              session.user.id,
              session.user.email
            );
            if (!mounted) return;
            if (!profile || !isTeamRole(profile.rol)) {
              await withTimeout(
                supabase.auth.signOut(),
                6000,
                'Cierre automático de sesión sin permisos'
              );
              if (mounted) {
                setCurrentUser(null);
                setRecoveryMode(false);
                setAuthError('Acceso restringido solo para personal autorizado');
              }
              return;
            }
            setAuthError(null);
            setCurrentUser(profile);
          } catch (err) {
            if (mounted) {
              setAuthError(
                err instanceof Error
                  ? err.message
                  : 'No se pudo verificar el rol del usuario.'
              );
            }
          }
        })();
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    if (!currentUser) return;
    setDataLoading(true);
    setDataError(null);

    try {
      const [usersResult, ticketsResult] = await Promise.allSettled([
        fetchAllUsers(),
        fetchOpenSupportTicketsCount(),
      ]);

      const errors: string[] = [];
      let loadedUsers: MoxiUser[] = [];

      if (usersResult.status === 'fulfilled') {
        loadedUsers = usersResult.value.users;
        setUsers(loadedUsers);
        if (usersResult.value.warnings.length > 0) {
          errors.push(...usersResult.value.warnings);
        }
      } else {
        errors.push(
          usersResult.reason instanceof Error
            ? usersResult.reason.message
            : 'Error cargando usuarios'
        );
      }

      if (ticketsResult.status === 'fulfilled') {
        setOpenTicketsCount(ticketsResult.value.openCount);
        if (ticketsResult.value.warning) {
          errors.push(ticketsResult.value.warning);
        }
      } else {
        errors.push(
          ticketsResult.reason instanceof Error
            ? ticketsResult.reason.message
            : 'Error cargando soporte_tickets'
        );
      }

      try {
        const tripsData = await fetchAllTrips(loadedUsers);
        setTrips(tripsData);
      } catch (tripErr) {
        errors.push(
          tripErr instanceof Error ? tripErr.message : 'Error cargando viajes'
        );
      }

      if (errors.length > 0) {
        setDataError(errors.join(' · '));
      } else {
        setLastUpdated(new Date());
      }
    } catch (err) {
      setDataError(
        err instanceof Error
          ? err.message
          : 'Error inesperado al sincronizar con Supabase.'
      );
    } finally {
      setDataLoading(false);
    }
  }, [currentUser]);

  // Initial workspace load & Realtime subscriptions
  useEffect(() => {
    if (!currentUser || !isSupabaseConfigured) return;

    let cancelled = false;
    const supabase = getSupabaseClient();
    const channels: ReturnType<typeof supabase.channel>[] = [];

    void loadWorkspaceData().then(() => {
      if (cancelled) return;
      const { userTables, tripTable } = getActiveSyncTables();

      userTables.forEach((tableName) => {
        const defaultRole = /(conductor|driver)/i.test(tableName)
          ? 'conductor'
          : 'pasajero';

        const ch = supabase
          .channel(`moxi-users-realtime-${tableName}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: tableName },
            (payload) => {
              if (payload.eventType === 'INSERT' && payload.new) {
                const inserted = normalizeMoxiUser(
                  payload.new as Record<string, unknown>,
                  null,
                  defaultRole,
                  tableName
                );
                setUsers((prev) => [
                  inserted,
                  ...prev.filter((u) => u.id !== inserted.id),
                ]);
              } else if (payload.eventType === 'UPDATE' && payload.new) {
                const updated = normalizeMoxiUser(
                  payload.new as Record<string, unknown>,
                  null,
                  defaultRole,
                  tableName
                );
                setUsers((prev) =>
                  prev.map((u) => {
                    if (u.id !== updated.id) return u;
                    const externalDocs = u.documentos_galeria.filter(
                      (doc) => doc.sourceTable !== tableName
                    );
                    const seenUrls = new Set(
                      updated.documentos_galeria.map((d) => d.url)
                    );
                    return {
                      ...u,
                      ...updated,
                      avatar_url: updated.avatar_url || u.avatar_url,
                      licencia_url: updated.licencia_url || u.licencia_url,
                      licencia_reverso_url:
                        updated.licencia_reverso_url || u.licencia_reverso_url,
                      soat_url: updated.soat_url || u.soat_url,
                      tarjeta_propiedad_url:
                        updated.tarjeta_propiedad_url || u.tarjeta_propiedad_url,
                      vehiculo_url: updated.vehiculo_url || u.vehiculo_url,
                      cedula_url: updated.cedula_url || u.cedula_url,
                      documentos_galeria: [
                        ...updated.documentos_galeria,
                        ...externalDocs.filter((d) => !seenUrls.has(d.url)),
                      ],
                    };
                  })
                );
              } else if (payload.eventType === 'DELETE' && payload.old) {
                const deletedId = String(
                  (payload.old as Record<string, unknown>).id ?? ''
                );
                setUsers((prev) => prev.filter((u) => u.id !== deletedId));
              }
            }
          )
          .subscribe();
        channels.push(ch);
      });

      const tripChannel = supabase
        .channel(`moxi-trips-realtime-${tripTable}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: tripTable },
          (payload) => {
            if (payload.eventType === 'INSERT' && payload.new) {
              const inserted = normalizeMoxiTrip(
                payload.new as Record<string, unknown>
              );
              setTrips((prev) => [
                inserted,
                ...prev.filter((t) => t.id !== inserted.id),
              ]);
            } else if (payload.eventType === 'UPDATE' && payload.new) {
              const updated = normalizeMoxiTrip(
                payload.new as Record<string, unknown>
              );
              setTrips((prev) =>
                prev.map((t) => (t.id === updated.id ? updated : t))
              );
            } else if (payload.eventType === 'DELETE' && payload.old) {
              const deletedId = String(
                (payload.old as Record<string, unknown>).id ?? ''
              );
              setTrips((prev) => prev.filter((t) => t.id !== deletedId));
            }
          }
        )
        .subscribe();
      channels.push(tripChannel);
    });

    return () => {
      cancelled = true;
      channels.forEach((ch) => {
        void supabase.removeChannel(ch);
      });
    };
  }, [currentUser, loadWorkspaceData]);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const supabase = getSupabaseClient();
      await withTimeout(supabase.auth.signOut(), 6000, 'Cierre de sesión');
    } catch {
      // Force local cleanup even if signOut request fails
    } finally {
      setCurrentUser(null);
      setUsers([]);
      setTrips([]);
      setActiveModule('overview');
      setSigningOut(false);
    }
  };

  const handleUserUpdated = (userId: string, patch: Partial<MoxiUser>) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, ...patch } : u))
    );
  };

  const handleRoleUpdated = (userId: string, newRole: UserRole) => {
    setUsers((prev) =>
      prev.map((u) => (u.id === userId ? { ...u, rol: newRole } : u))
    );
  };

  const pendingApprovalsCount = useMemo(
    () =>
      users.filter(
        (u) =>
          u.rol === 'conductor' &&
          (u.estado_verificacion === 'pendiente' ||
            u.estado_verificacion === 'en_revision')
      ).length,
    [users]
  );

  const blockedUsersCount = useMemo(
    () =>
      users.filter(
        (u) =>
          (u.rol === 'conductor' || u.rol === 'pasajero') &&
          (u.bloqueado || u.calificacion <= 1.4)
      ).length,
    [users]
  );

  const handleSaveNewPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryError(null);

    if (newPassword.length < 6) {
      setRecoveryError('La contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setRecoveryError('Las contraseñas no coinciden.');
      return;
    }

    setUpdatingPassword(true);
    try {
      const supabase = getSupabaseClient();
      const { error } = await withTimeout(
        supabase.auth.updateUser({ password: newPassword }),
        10000,
        'Actualización de contraseña'
      );
      if (error) throw new Error(error.message);

      const {
        data: { user },
      } = await withTimeout(supabase.auth.getUser(), 8000, 'Lectura de usuario');

      if (user) {
        const profile = await fetchUserProfileByAuth(user.id, user.email);
        if (!profile || !isTeamRole(profile.rol)) {
          await withTimeout(supabase.auth.signOut(), 6000, 'Cierre de sesión');
          setRecoveryMode(false);
          setCurrentUser(null);
          setAuthError('Acceso restringido solo para personal autorizado');
          return;
        }
        setCurrentUser(profile);
      }

      setRecoveryMode(false);
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setRecoveryError(
        err instanceof Error
          ? err.message
          : 'No se pudo configurar la nueva contraseña.'
      );
    } finally {
      setUpdatingPassword(false);
    }
  };

  if (authChecking) {
    return (
      <div className="flex min-h-screen w-full flex-col items-center justify-center bg-[#0B1120] text-white">
        <Loader2 className="h-8 w-8 animate-spin text-[#FACC15]" />
        <p className="mt-4 text-sm text-[#94A3B8]">
          Verificando credenciales y permisos en Supabase...
        </p>
      </div>
    );
  }

  if (recoveryMode) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#0B1120] px-6 text-[#F8FAFC]">
        <form
          onSubmit={handleSaveNewPassword}
          className="w-full max-w-md space-y-5 rounded-2xl border border-white/10 bg-[#151E32] p-8 shadow-2xl"
        >
          <div className="space-y-1.5">
            <h2 className="text-xl font-bold text-white">
              Configurar contraseña de acceso
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Define tu contraseña para ingresar al Centro de Control Moxi en
              modo con contraseña.
            </p>
          </div>

          {recoveryError && (
            <div
              role="alert"
              className="rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-200"
            >
              {recoveryError}
            </div>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor="recovery-password"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              Nueva contraseña
            </label>
            <input
              id="recovery-password"
              type="password"
              required
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Mínimo 6 caracteres"
              className="w-full rounded-xl border border-white/10 bg-[#0B1120] px-4 py-2.5 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="recovery-confirm"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              Confirmar contraseña
            </label>
            <input
              id="recovery-confirm"
              type="password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Repite la contraseña"
              className="w-full rounded-xl border border-white/10 bg-[#0B1120] px-4 py-2.5 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </div>

          <button
            type="submit"
            disabled={updatingPassword}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#FACC15] px-5 py-3 text-sm font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-60 cursor-pointer"
          >
            {updatingPassword ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Guardando contraseña...
              </>
            ) : (
              'Guardar contraseña e ingresar'
            )}
          </button>
        </form>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginView
        externalError={authError}
        onAuthenticated={(user) => {
          setAuthError(null);
          setCurrentUser(user);
        }}
      />
    );
  }

  const effectiveModule: ModuleId =
    activeModule === 'team' && currentUser.rol !== 'admin'
      ? 'overview'
      : activeModule;

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#0B1120] text-[#F8FAFC]">
      <Sidebar
        currentUser={currentUser}
        activeModule={effectiveModule}
        onSelectModule={setActiveModule}
        onSignOut={handleSignOut}
        signingOut={signingOut}
        pendingApprovalsCount={pendingApprovalsCount}
        blockedUsersCount={blockedUsersCount}
      />

      <main className="flex-1 overflow-y-auto px-8 py-7">
        <div className="mx-auto max-w-[1440px] space-y-6">
          {dataError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-200"
            >
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
                <span>{dataError}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadWorkspaceData()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500/25 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reintentar
              </button>
            </div>
          )}

          {effectiveModule === 'overview' && (
            <OverviewMapModule
              users={users}
              trips={trips}
              openTicketsCount={openTicketsCount}
              loading={dataLoading}
              lastUpdated={lastUpdated}
              onRefresh={() => void loadWorkspaceData()}
              onNavigateModule={setActiveModule}
            />
          )}

          {effectiveModule === 'moderation' && (
            <ModerationModule
              users={users}
              loading={dataLoading}
              onUserUpdated={handleUserUpdated}
            />
          )}

          {effectiveModule === 'approvals' && (
            <DriverApprovalModule
              users={users}
              loading={dataLoading}
              onDriverUpdated={handleUserUpdated}
            />
          )}

          {effectiveModule === 'messaging' && (
            <MessagingCenterModule currentUser={currentUser} users={users} />
          )}

          {effectiveModule === 'team' && (
            <TeamManagementModule
              currentUser={currentUser}
              users={users}
              loading={dataLoading}
              onUserRoleUpdated={handleRoleUpdated}
            />
          )}
        </div>
      </main>
    </div>
  );
}
