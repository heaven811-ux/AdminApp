import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Megaphone,
  RefreshCw,
  Search,
  Send,
  User,
  Users,
} from 'lucide-react';
import {
  fetchNotifications,
  sendMoxiNotification,
} from '../lib/moxiService';
import {
  formatRoleLabel,
  type BroadcastAudience,
  type MessagePriority,
  type MessageScope,
  type MoxiNotification,
  type MoxiUser,
} from '../types/moxi';

interface MessagingCenterModuleProps {
  currentUser: MoxiUser;
  users: MoxiUser[];
}

export const MessagingCenterModule: React.FC<MessagingCenterModuleProps> = ({
  currentUser,
  users,
}) => {
  const [scope, setScope] = useState<MessageScope>('masivo');
  const [audience, setAudience] = useState<BroadcastAudience>('todos');
  const [priority, setPriority] = useState<MessagePriority>('informativo');
  const [recipientSearch, setRecipientSearch] = useState('');
  const [selectedRecipientId, setSelectedRecipientId] = useState<string>('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const [sending, setSending] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [missingNotifTable, setMissingNotifTable] = useState(false);
  const [notifications, setNotifications] = useState<MoxiNotification[]>([]);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const targetableUsers = useMemo(
    () =>
      users.filter((u) => u.rol === 'conductor' || u.rol === 'pasajero'),
    [users]
  );

  const matchingRecipients = useMemo(() => {
    const q = recipientSearch.trim().toLowerCase();
    if (!q) return targetableUsers.slice(0, 25);
    return targetableUsers
      .filter(
        (u) =>
          u.nombre.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.telefono.toLowerCase().includes(q) ||
          u.vehiculo_placa.toLowerCase().includes(q)
      )
      .slice(0, 25);
  }, [targetableUsers, recipientSearch]);

  const selectedRecipient = useMemo(
    () => targetableUsers.find((u) => u.id === selectedRecipientId) || null,
    [targetableUsers, selectedRecipientId]
  );

  const loadHistory = async () => {
    setHistoryLoading(true);
    try {
      const result = await fetchNotifications();
      setNotifications(result.notifications);
      setMissingNotifTable(result.missingTable);
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `No se pudo cargar el historial: ${err.message}`
            : 'Error cargando historial de comunicados.',
      });
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    void loadHistory();
  }, []);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!title.trim() || !body.trim()) {
      setFeedback({
        type: 'error',
        text: 'Completa el asunto y el mensaje antes de enviar.',
      });
      return;
    }

    if (scope === 'directo' && !selectedRecipient) {
      setFeedback({
        type: 'error',
        text: 'Selecciona un conductor o pasajero destinatario.',
      });
      return;
    }

    setSending(true);
    try {
      const created = await sendMoxiNotification({
        titulo: title.trim(),
        mensaje: body.trim(),
        tipo: scope,
        audiencia: scope === 'masivo' ? audience : 'usuario',
        destinatario_id: scope === 'directo' ? selectedRecipient!.id : null,
        destinatario_nombre:
          scope === 'directo' ? selectedRecipient!.nombre : null,
        prioridad: priority,
        enviado_por: currentUser.email || currentUser.nombre,
      });

      setNotifications((prev) => [created, ...prev]);
      setTitle('');
      setBody('');
      setFeedback({
        type: 'success',
        text:
          scope === 'masivo'
            ? 'Comunicado masivo registrado y despachado correctamente.'
            : `Mensaje directo enviado a ${selectedRecipient!.nombre} sin alterar su estado de verificación.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? `Error al enviar comunicado: ${err.message}`
            : 'No se pudo enviar el mensaje.',
      });
    } finally {
      setSending(false);
    }
  };

  const getPriorityText = (p: MessagePriority) => {
    if (p === 'urgente') return { label: 'Urgente', cls: 'text-red-400' };
    if (p === 'importante')
      return { label: 'Importante', cls: 'text-[#FACC15]' };
    return { label: 'Informativo', cls: 'text-sky-400' };
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-white">
          Centro de Mensajes y Notificaciones
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Envío de comunicados masivos o mensajes directos a conductores y
          pasajeros sin modificar estados de aprobación ni calificaciones.
        </p>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/35 bg-red-500/10 text-red-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline opacity-75 hover:opacity-100 cursor-pointer"
          >
            Ocultar
          </button>
        </div>
      )}

      {missingNotifTable && (
        <div className="flex items-center gap-3 rounded-xl border border-[#FACC15]/25 bg-[#FACC15]/10 px-4 py-3 text-xs text-[#FEF08A]">
          <AlertCircle className="h-4 w-4 shrink-0 text-[#FACC15]" />
          <span>
            No se detectó la tabla{' '}
            <code className="text-white">notificaciones</code> o{' '}
            <code className="text-white">mensajes</code> en Supabase. Créala
            para almacenar y despachar comunicados en tiempo real.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.1fr_0.9fr] items-start">
        {/* Composer Card */}
        <form
          onSubmit={handleSend}
          className="space-y-5 rounded-xl border border-white/10 bg-[#151E32] p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
            <h3 className="text-base font-semibold text-white">
              Redactar Notificación
            </h3>

            <div className="flex items-center rounded-lg border border-white/10 bg-[#0B1120] p-1">
              <button
                type="button"
                onClick={() => setScope('masivo')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                  scope === 'masivo'
                    ? 'bg-[#FACC15] text-[#0B1120] font-semibold'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Users className="h-3.5 w-3.5" />
                Comunicado Masivo
              </button>
              <button
                type="button"
                onClick={() => setScope('directo')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer whitespace-nowrap ${
                  scope === 'directo'
                    ? 'bg-[#FACC15] text-[#0B1120] font-semibold'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <User className="h-3.5 w-3.5" />
                Mensaje Directo
              </button>
            </div>
          </div>

          {scope === 'masivo' ? (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#CBD5E1]">
                Audiencia destinataria
              </label>
              <div className="grid grid-cols-3 gap-3">
                {(
                  [
                    {
                      id: 'todos',
                      title: 'Todos los usuarios',
                      desc: 'Conductores y pasajeros',
                    },
                    {
                      id: 'conductores',
                      title: 'Solo Conductores',
                      desc: 'Flota registrada',
                    },
                    {
                      id: 'pasajeros',
                      title: 'Solo Pasajeros',
                      desc: 'Usuarios solicitantes',
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAudience(item.id)}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      audience === item.id
                        ? 'border-[#FACC15] bg-[#FACC15]/10'
                        : 'border-white/10 bg-[#0B1120] hover:border-white/25'
                    }`}
                  >
                    <p
                      className={`text-xs font-semibold ${
                        audience === item.id ? 'text-[#FACC15]' : 'text-white'
                      }`}
                    >
                      {item.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                      {item.desc}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <label className="block text-xs font-medium text-[#CBD5E1]">
                Seleccionar conductor o pasajero específico
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
                <input
                  type="text"
                  value={recipientSearch}
                  onChange={(e) => setRecipientSearch(e.target.value)}
                  placeholder="Filtrar destinatario por nombre, correo o placa..."
                  className="w-full rounded-lg border border-white/10 bg-[#0B1120] py-2 pl-10 pr-4 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
                />
              </div>

              <div className="max-h-44 overflow-y-auto rounded-xl border border-white/10 bg-[#0B1120] divide-y divide-white/[0.06]">
                {matchingRecipients.length === 0 ? (
                  <p className="p-4 text-xs text-[#94A3B8] text-center">
                    No se encontraron conductores ni pasajeros coincidentes.
                  </p>
                ) : (
                  matchingRecipients.map((u) => {
                    const isPicked = selectedRecipientId === u.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => setSelectedRecipientId(u.id)}
                        className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition cursor-pointer ${
                          isPicked ? 'bg-[#FACC15]/15' : 'hover:bg-white/[0.03]'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            {u.nombre}
                          </p>
                          <p className="text-[11px] text-[#94A3B8] truncate">
                            {u.email || u.telefono}
                            {u.rol === 'conductor'
                              ? ` · Placa ${u.vehiculo_placa}`
                              : ''}
                          </p>
                        </div>
                        <span
                          className={`text-[11px] font-medium shrink-0 ${
                            isPicked ? 'text-[#FACC15]' : 'text-[#94A3B8]'
                          }`}
                        >
                          {formatRoleLabel(u.rol)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              {selectedRecipient && (
                <p className="text-xs text-[#FACC15]">
                  Destinatario seleccionado:{' '}
                  <span className="font-semibold text-white">
                    {selectedRecipient.nombre}
                  </span>{' '}
                  ({formatRoleLabel(selectedRecipient.rol)})
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="msg-title"
                className="block text-xs font-medium text-[#CBD5E1]"
              >
                Asunto / Título
              </label>
              <input
                id="msg-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Actualización de tarifas en zona norte"
                className="w-full rounded-lg border border-white/10 bg-[#0B1120] px-3.5 py-2.5 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="msg-priority"
                className="block text-xs font-medium text-[#CBD5E1]"
              >
                Prioridad
              </label>
              <select
                id="msg-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as MessagePriority)}
                className="w-full rounded-lg border border-white/10 bg-[#0B1120] px-3.5 py-2.5 text-sm text-white outline-none focus:border-[#FACC15]"
              >
                <option value="informativo">Informativo</option>
                <option value="importante">Importante</option>
                <option value="urgente">Urgente</option>
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="msg-body"
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              Contenido del comunicado
            </label>
            <textarea
              id="msg-body"
              rows={5}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Redacta el aviso operativo claro y conciso para los destinatarios..."
              className="w-full rounded-lg border border-white/10 bg-[#0B1120] p-3.5 text-sm text-white placeholder-[#64748B] outline-none focus:border-[#FACC15]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-4">
            <p className="text-xs text-[#94A3B8]">
              Canal independiente: no altera aprobación ni bloqueo de cuentas.
            </p>
            <button
              type="submit"
              disabled={sending}
              className="inline-flex items-center gap-2 rounded-xl bg-[#FACC15] px-5 py-2.5 text-xs font-semibold text-[#0B1120] transition hover:bg-[#FDE047] disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              {sending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Enviando...
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  {scope === 'masivo'
                    ? 'Enviar comunicado masivo'
                    : 'Enviar mensaje directo'}
                </>
              )}
            </button>
          </div>
        </form>

        {/* Sent Notifications Log */}
        <div className="flex h-[620px] flex-col overflow-hidden rounded-xl border border-white/10 bg-[#151E32]">
          <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
            <div>
              <h3 className="text-base font-semibold text-white">
                Historial de Envíos
              </h3>
              <p className="text-xs text-[#94A3B8]">
                Últimos comunicados emitidos desde Centro de Control
              </p>
            </div>
            <button
              type="button"
              onClick={loadHistory}
              disabled={historyLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#0B1120] px-3 py-1.5 text-xs text-[#CBD5E1] hover:text-white cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${historyLoading ? 'animate-spin' : ''}`}
              />
              Actualizar
            </button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
            {historyLoading && notifications.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#94A3B8]">
                Cargando historial de notificaciones...
              </div>
            ) : notifications.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                <Megaphone className="h-8 w-8 text-[#475569]" />
                <p className="mt-3 text-sm font-medium text-white">
                  Aún no hay comunicados registrados
                </p>
                <p className="mt-1 text-xs text-[#94A3B8]">
                  Los mensajes masivos o directos que envíes aparecerán
                  listados aquí.
                </p>
              </div>
            ) : (
              notifications.map((n) => {
                const pInfo = getPriorityText(n.prioridad);
                return (
                  <div key={n.id} className="space-y-1.5 px-5 py-4">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className={`font-semibold ${pInfo.cls}`}>
                        {pInfo.label} ·{' '}
                        {n.tipo === 'masivo'
                          ? `Masivo (${n.audiencia})`
                          : `Directo (${n.destinatario_nombre || 'Usuario'})`}
                      </span>
                      <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                        {new Date(n.created_at).toLocaleString('es-CO', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-white">
                      {n.titulo}
                    </p>
                    <p className="text-xs text-[#CBD5E1] leading-relaxed">
                      {n.mensaje}
                    </p>
                    <p className="text-[11px] text-[#64748B]">
                      Enviado por {n.enviado_por}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
