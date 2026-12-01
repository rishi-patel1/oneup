import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { explainError, getRoomReactions, sendRoomReaction } from '../multiplayer/api';
import { REACTIONS, REACTION_COOLDOWN_MS, type ReactionKind, type RoomReactionsState } from '../multiplayer/reactions';
import { mergeReactionDisplay, type VisibleReaction } from '../multiplayer/reaction-display';
import './room-reactions.css';

interface RoomReactionsProps {
  roomId: string;
  roomCode: string;
  roundId: string;
  userId: string;
  active: boolean;
  canReact: boolean;
  target: { user_id: string; nickname: string } | null;
  refreshKey: number;
  onRoomUnavailable: (cause: unknown) => boolean;
}

function snapshotTime(timestamp: string): bigint {
  const extra = (/\.(\d+)/.exec(timestamp)?.[1] ?? '').slice(3, 9).padEnd(6, '0');
  return BigInt(Date.parse(timestamp)) * 1_000_000n + BigInt(extra);
}

/** A reserved strip keeps reactions beside the game, without covering or moving its controls. */
export default function RoomReactions({ roomId, roomCode, roundId, userId, active, canReact, target, refreshKey, onRoomUnavailable }: RoomReactionsProps) {
  const id = useId();
  const scope = `${roomId}:${roundId}:${userId}`;
  const [display, setDisplay] = useState<{ scope: string; items: VisibleReaction[] }>({ scope, items: [] });
  const [hidden, setHidden] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [sendError, setSendError] = useState<{ scope: string; target: string; text: string } | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const memoryScope = useRef(scope);
  const seen = useRef(new Set<string>());
  const items = useRef<VisibleReaction[]>([]);
  const acceptedTime = useRef<bigint | null>(null);
  const cooldownUntil = useRef(0);
  const inFlightSend = useRef<object | null>(null);
  const pending = useRef<{ kind: ReactionKind; targetId: string; clientId: string } | null>(null);
  const refresh = useRef<(force?: boolean) => void>(() => {});
  const latest = useRef({ scope, active, canReact, targetId: target?.user_id, onRoomUnavailable });
  latest.current = { scope, active, canReact, targetId: target?.user_id, onRoomUnavailable };

  const accept = useCallback((next: RoomReactionsState, requestedAt: number) => {
    if (next.room_id !== roomId || next.round_id !== roundId) return;
    const timestamp = snapshotTime(next.server_now);
    if (acceptedTime.current !== null && timestamp < acceptedTime.current) return;
    acceptedTime.current = timestamp;
    const receivedAt = Date.now();
    const wait = next.next_allowed_at ? Math.max(0, Date.parse(next.next_allowed_at) - Date.parse(next.server_now)) : 0;
    cooldownUntil.current = Math.max(cooldownUntil.current, receivedAt + wait);
    setCooldown(cooldownUntil.current);
    items.current = mergeReactionDisplay(items.current, next, seen.current, receivedAt, requestedAt);
    setDisplay({ scope, items: items.current });
    setNow(receivedAt);
    setReconnecting(false);
  }, [roomId, roundId, scope]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);

  useEffect(() => {
    const token = ++generation.current;
    let stopped = false, inFlight = false, lastRequested = 0;
    let controller: AbortController | null = null;
    if (memoryScope.current !== scope) {
      memoryScope.current = scope;
      seen.current = new Set(); acceptedTime.current = null; cooldownUntil.current = 0;
      setCooldown(0);
    }
    items.current = [];
    setDisplay({ scope, items: [] }); setSendError(null); setReconnecting(false);
    inFlightSend.current = null; pending.current = null; setSending(false);
    const current = () => !stopped && mounted.current && token === generation.current
      && latest.current.scope === scope && latest.current.active;
    const fetchReactions = async (force = false) => {
      if (!active || !current() || inFlight || (!force && Date.now() - lastRequested < 350)) return;
      inFlight = true;
      const requestedAt = Date.now(); lastRequested = requestedAt;
      const request = new AbortController(); controller = request;
      const timeout = setTimeout(() => request.abort(), 10_000);
      try {
        const next = await getRoomReactions(roomCode, roomId, roundId, request.signal);
        if (current()) accept(next, requestedAt);
      } catch (cause) {
        if (current() && !latest.current.onRoomUnavailable(cause)) setReconnecting(true);
      } finally {
        clearTimeout(timeout);
        if (controller === request) controller = null;
        inFlight = false;
      }
    };
    refresh.current = force => { void fetchReactions(force); };
    void fetchReactions(true);
    const poll = active ? setInterval(() => { void fetchReactions(); }, 1500) : null;
    const clock = active ? setInterval(() => setNow(Date.now()), 200) : null;
    return () => {
      stopped = true; controller?.abort();
      if (poll) clearInterval(poll);
      if (clock) clearInterval(clock);
      refresh.current = () => {};
    };
  }, [scope, active, roomCode, roomId, roundId, accept]);

  useEffect(() => { refresh.current(); }, [refreshKey]);
  useEffect(() => { pending.current = null; setSendError(null); }, [target?.user_id, canReact]);

  const send = async (kind: ReactionKind) => {
    if (!active || !canReact || !target || target.user_id === userId || inFlightSend.current || Date.now() < cooldownUntil.current) return;
    const targetId = target.user_id;
    const attempt = pending.current?.kind === kind && pending.current.targetId === targetId
      ? pending.current : { kind, targetId, clientId: crypto.randomUUID() };
    pending.current = attempt;
    const token = generation.current;
    const requestToken = {};
    const requestedAt = Date.now();
    const current = () => mounted.current && token === generation.current && latest.current.scope === scope && latest.current.active;
    inFlightSend.current = requestToken;
    cooldownUntil.current = requestedAt + REACTION_COOLDOWN_MS;
    setCooldown(cooldownUntil.current); setNow(requestedAt); setSending(true); setSendError(null);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const next = await Promise.race([
        sendRoomReaction(roomCode, roomId, roundId, attempt.clientId, targetId, kind),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Reaction send timed out.')), 10_000); }),
      ]);
      if (!current()) return;
      accept(next, requestedAt);
      if (pending.current === attempt) pending.current = null;
    } catch (cause) {
      if (current() && !latest.current.onRoomUnavailable(cause)) {
        setSendError({ scope, target: targetId, text: explainError(cause) });
        refresh.current(true);
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      if (current() && inFlightSend.current === requestToken) { inFlightSend.current = null; setSending(false); }
    }
  };

  if (!active) return null;
  const visible = !hidden && display.scope === scope ? display.items.filter(item => item.expiresAt > now) : [];
  const wait = Math.max(0, Math.ceil((cooldown - now) / 1000));
  const targetError = sendError?.scope === scope && sendError.target === target?.user_id ? sendError.text : '';
  return <section className="room-reactions" aria-label="Room reactions">
    <div className="room-reactions-heading"><span>FROM THE SIDELINES</span><button type="button" aria-pressed={!hidden} onClick={() => setHidden(value => !value)}>{hidden ? <Eye size={13} /> : <EyeOff size={13} />}{hidden ? 'Show reactions' : 'Hide reactions'}</button></div>
    <div className="room-reactions-feed" role="log" aria-label="Live spectator reactions" aria-live="polite" aria-relevant="additions" aria-atomic="false">
      {visible.length ? visible.map(({ reaction }) => {
        const choice = REACTIONS.find(item => item.kind === reaction.kind)!;
        return <article className="room-reaction-card" key={reaction.id}><span className="room-reaction-emoji" aria-hidden="true">{choice.emoji}</span><div><strong>{choice.label}</strong><p><span>{reaction.nickname}</span><span aria-hidden="true"> → </span><span className="room-reaction-target">{reaction.target_nickname}</span></p></div></article>;
      }) : <p className="room-reactions-empty" aria-hidden="true">{hidden ? 'A little quiet for the grid.' : reconnecting ? 'Reactions are reconnecting. Keep finding your rhythm.' : 'A little encouragement. A little chaos. Your grid stays clear.'}</p>}
    </div>
    {canReact && target && <div className="room-reactions-picker" aria-label={`React to ${target.nickname}`} onKeyDown={event => event.stopPropagation()}>
      <div className="room-reactions-picker-heading"><span>React to <strong>{target.nickname}</strong></span><small id={`${id}-hint`}>{sending ? 'Sending…' : wait ? `Ready in ${wait}s` : 'Everyone in the room can see it'}</small></div>
      <div className="room-reaction-options">{REACTIONS.map(choice => <button key={choice.kind} type="button" disabled={sending || wait > 0} aria-label={`Send reaction: ${choice.label}`} aria-describedby={`${id}-hint`} onClick={() => { void send(choice.kind); }}><span aria-hidden="true">{choice.emoji}</span><span>{choice.label}</span></button>)}</div>
      {targetError && <p className="room-reactions-error" role="status">{targetError}</p>}
    </div>}
  </section>;
}
