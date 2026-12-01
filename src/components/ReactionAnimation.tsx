import { useRef, type CSSProperties } from 'react';
import { REACTION_LIFETIME_MS, type ReactionKind } from '../multiplayer/reactions';
import './reaction-animation.css';

/** Small original illustrations, shared by the effect and its reaction button. */
export function ReactionGlyph({ kind }: { kind: ReactionKind }) {
  return <svg className={`reaction-glyph reaction-glyph--${kind}`} viewBox="0 0 120 120" aria-hidden="true" focusable="false">
    <g stroke="#31453a" strokeWidth="3.7" strokeLinecap="round" strokeLinejoin="round">
      {kind === 'snail' && <>
        <path className="reaction-snail-body" fill="#f2d77e" d="M14 87c7-10 17-15 29-15h35l9-20c3-7 11-7 14 0l4 28c1 8-7 15-18 15H17c-8 0-10-5-3-8Z" />
        <g className="reaction-snail-shell"><circle cx="51" cy="62" r="28" fill="#8fbab2" /><path fill="none" d="M42 82c-22-12-17-39 4-41 18-2 27 20 14 29-10 8-25-4-18-14 4-5 13-4 13 2" /></g>
        <path fill="none" d="m89 53-5-14m15 14 5-15" /><circle cx="83" cy="37" r="4" fill="#31453a" stroke="none" /><circle cx="105" cy="36" r="4" fill="#31453a" stroke="none" />
        <path fill="none" d="M91 73q5 5 9-1" />
      </>}
      {kind === 'goose' && <>
        <path className="reaction-goose-foot reaction-goose-foot--back" fill="#efa451" d="m44 86-2 17 14 2-11-8 5-10" />
        <path className="reaction-goose-foot" fill="#efa451" d="m66 87 1 16 15-1-11-6 1-12" />
        <path fill="#fff8e8" d="M20 64 9 54l5 24c7 17 37 20 55 11 13-6 14-17 14-31V41c10-1 15-7 13-15-3-12-19-14-27-5-6 7-4 19-4 32-18-9-36-3-45 11Z" />
        <path className="reaction-goose-wing" fill="#eee5ca" d="M30 66c14-6 27-2 29 5-1 11-22 15-30 3" />
        <path fill="#efa451" d="m95 29 16 6-16 5Z" /><circle cx="85" cy="28" r="2.8" fill="#31453a" stroke="none" />
      </>}
      {kind === 'thinking' && <>
        <path fill="#efa9b4" d="M59 21c-11-9-26-3-27 9-15-1-24 11-19 24-13 12-6 29 7 32 1 14 18 22 29 13 6 8 17 8 23 0 13 9 28 1 29-13 15-5 19-22 7-32 5-14-5-25-18-24-3-14-21-17-31-9Z" />
        <path fill="none" d="M60 25v71M34 31q18 3 14 19M18 54q13-6 19 5m-15 25q3-17 17-14m9 6q-9 8-3 18m43-63q-18 3-14 19m29 5q-13-7-19 4m15 26q-3-18-17-15m-10 6q10 8 4 18" />
        <circle cx="44" cy="61" r="3" fill="#31453a" stroke="none" /><circle cx="77" cy="61" r="3" fill="#31453a" stroke="none" /><path fill="none" d="M53 77q8 7 15 0" />
      </>}
      {kind === 'tea' && <>
        <g className="reaction-tea-steam" fill="none" stroke="#88aaa1"><path d="M38 40c-13-12 9-15 1-28" /><path d="M59 36c-12-12 10-15 2-28" /><path d="M80 40c-12-12 9-15 1-28" /></g>
        <path fill="none" strokeWidth="8" d="M90 57h8c20 0 19 27-7 26" />
        <path fill="#fff5db" d="M23 48h68v34c0 18-13 24-34 24S23 99 23 82Z" />
        <path fill="#91b8a4" stroke="none" d="M25 73h64v13H25Z" /><path fill="none" d="M20 108h76" />
        <g className="reaction-tea-tag"><path fill="none" strokeWidth="2.5" d="M73 49v37" /><path fill="#edca79" strokeWidth="2.5" d="m68 86 5-4 6 4v12H68Z" /></g>
      </>}
      {kind === 'popcorn' && <>
        <path fill="#fff0b3" d="M19 47c-9-9-2-24 9-23 0-13 17-20 26-9 7-14 27-13 30 3 13-7 27 4 23 17 13 8 5 23-9 23H27Z" />
        <path fill="#fff8e8" d="m20 49 13 59h57l12-59Z" />
        <path fill="#da8478" stroke="none" d="m25 51 9 54h12l-4-54Zm30 0 1 54h13l1-54Zm28 0-6 54h12l11-54Z" />
        <path fill="none" d="m20 49 13 59h57l12-59ZM38 30l6 7m28-16-4 8m22 8-7 4" />
      </>}
      {kind === 'hype' && <>
        <path fill="#e6a15a" d="M61 10c8 23 37 34 39 59 2 23-15 40-38 40S21 96 21 74c0-17 12-29 17-38 0 16 6 21 10 21 13-15 16-29 13-47Z" />
        <path fill="#f7d87f" stroke="none" d="M62 49c7 17 22 21 22 36 0 12-9 21-22 21S39 98 39 85c0-12 12-19 13-29 5 5 6 9 6 15 6-9 7-14 4-22Z" />
        <path fill="#fff6cb" stroke="none" d="M62 78c2 9 11 12 10 19-1 6-6 9-11 9s-10-3-10-9c0-8 10-11 11-19Z" />
      </>}
    </g>
  </svg>;
}

const popcornFlights = [
  [-75, -94, -24], [-34, -130, 18], [15, -144, -12], [60, -112, 32], [86, -61, -15],
];

/** The initial delay keeps a late delivery on the existing six-second timeline. */
export default function ReactionAnimation({ kind, slot, remainingMs }: { kind: ReactionKind; slot: number; remainingMs: number }) {
  const timing = useRef(Math.max(0, Math.min(REACTION_LIFETIME_MS, Number.isFinite(remainingMs) ? remainingMs : 0)));
  const style = {
    '--reaction-delay': `${timing.current - REACTION_LIFETIME_MS}ms`,
    '--reaction-lane': Math.max(0, Math.min(1, slot)),
  } as CSSProperties;
  return <div className={`reaction-animation reaction-animation--${kind} reaction-animation--slot-${slot % 2}`} data-reaction-kind={kind} aria-hidden="true" style={style}>
    <span className="reaction-animation-actor"><ReactionGlyph kind={kind} />
      {kind === 'goose' && <><i className="reaction-honk-ring" /><i className="reaction-honk-ring reaction-honk-ring--second" /></>}
      {kind === 'thinking' && <><i className="reaction-thought reaction-thought--one" /><i className="reaction-thought reaction-thought--two" /><i className="reaction-thought reaction-thought--three" /></>}
      {kind === 'popcorn' && popcornFlights.map(([x, y, turn], index) => <i key={index} className="reaction-popcorn-kernel" style={{ '--particle-x': `${x}px`, '--particle-y': `${y}px`, '--particle-turn': `${turn}deg`, '--particle-delay': `${index * 150}ms` } as CSSProperties} />)}
      {kind === 'hype' && Array.from({ length: 7 }, (_, index) => <i key={index} className={`reaction-confetti reaction-confetti--${index % 3}`} style={{ '--particle-x': `${(index - 3) * 28}px`, '--particle-y': `${-95 - (index % 3) * 24}px`, '--particle-turn': `${(index - 3) * 36}deg`, '--particle-delay': `${index * 100}ms` } as CSSProperties} />)}
    </span>
  </div>;
}
