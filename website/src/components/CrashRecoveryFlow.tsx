import React, { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AppIcon } from './AppIcon';

interface FaultScenario {
  id: 'normal' | 'sigkill' | 'offline' | 'expired' | 'etag';
  label: string;
  icon: string;
  step1Code: string;
  step1Meta: string;
  step2Status: string;
  step2Ok: boolean;
  step2Meta: string;
  step3Status: string;
  step3Ok: boolean;
  step3Meta: string;
  step4Code: string;
  step4Meta: string;
  outcomeTitle: string;
  outcomeSub: string;
  outcomeBadge: string;
}

const SCENARIOS: FaultScenario[] = [
  {
    id: 'normal',
    label: 'Chunk Commit',
    icon: 'ph:check-circle-duotone',
    step1Code: 'Range: bytes=4194304-8388607',
    step1Meta: '4 MB parallel chunk arrives with If-Range validator.',
    step2Status: 'Flushed to OPFS',
    step2Ok: true,
    step2Meta: 'SyncAccessHandle.write() + handle.flush() completes on disk.',
    step3Status: 'CRC32 Verified',
    step3Ok: true,
    step3Meta: 'Exact byte checksum 0x8f2c9a14 computed over written slice.',
    step4Code: 'durability: "strict" -> done',
    step4Meta: 'IndexedDB journal commits chunk #1 only after disk flush.',
    outcomeTitle: 'Zero silent corruption guarantee',
    outcomeSub: 'No code path marks a chunk done before OPFS flush, CRC32 check, and final media verification pass.',
    outcomeBadge: 'OPFS flush + CRC32 + media verified',
  },
  {
    id: 'sigkill',
    label: 'SIGKILL / Crash',
    icon: 'ph:lightning-duotone',
    step1Code: 'Process killed at 63% (chunk #18)',
    step1Meta: 'Browser receives SIGKILL mid-write; chunks #0–#17 already flushed.',
    step2Status: 'Partial Tail Discarded',
    step2Ok: false,
    step2Meta: 'Chunk #18 never reached strict IDB commit — safely ignored.',
    step3Status: 'verifyTail() Pass',
    step3Ok: true,
    step3Meta: 'On reopen, Dloader CRC-checks crash tail in constant 256 KB RAM.',
    step4Code: 'Resume from chunk #18 / 28',
    step4Meta: 'Recovery banner surfaces one-click Resume with 0 wasted gigabytes.',
    outcomeTitle: 'Exact resume from last durable boundary',
    outcomeSub: 'Verified under 1.1× transfer overhead on Range-capable servers across Chrome and Firefox.',
    outcomeBadge: '0% progress lost · SHA-256 exact',
  },
  {
    id: 'offline',
    label: 'Wi-Fi Drop',
    icon: 'ph:wifi-slash-duotone',
    step1Code: 'ERR_INTERNET_DISCONNECTED',
    step1Meta: '6-second stall watchdog aborts hung sockets cleanly.',
    step2Status: 'Committed Chunks Safe',
    step2Ok: true,
    step2Meta: 'Completed chunks remain untouched inside OPFS staging.',
    step3Status: 'waiting_network',
    step3Ok: false,
    step3Meta: 'Job enters typed waiting_network state instead of failing.',
    step4Code: 'Auto-resume on reconnect',
    step4Meta: 'Fetches only missing ranges once connectivity returns.',
    outcomeTitle: 'No manual restart on flaky networks',
    outcomeSub: 'Handles 429/503 Retry-After backoff and automatic reconnect.',
    outcomeBadge: 'Typed state: waiting_network',
  },
  {
    id: 'expired',
    label: 'Expired URL (403)',
    icon: 'ph:link-break-duotone',
    step1Code: 'HTTP 403 / 410 Token Expired',
    step1Meta: 'Signed CDN token expires midway through a long download.',
    step2Status: 'needs_refresh',
    step2Ok: false,
    step2Meta: 'Transitions to typed url_expired state; keeps all OPFS chunks.',
    step3Status: 'Source Descriptor Refresh',
    step3Ok: true,
    step3Meta: 'Re-extracts fresh signed URL and checks Content-Length / ETag.',
    step4Code: 'Continue remaining chunks',
    step4Meta: 'Finishes transfer without throwing away completed data.',
    outcomeTitle: 'Cookie-free automatic URL refresh',
    outcomeSub: 'Re-acquires signed CDN URLs without storing sensitive cookies.',
    outcomeBadge: 'Typed code: url_expired',
  },
  {
    id: 'etag',
    label: 'ETag Changed',
    icon: 'ph:warning-duotone',
    step1Code: 'If-Range mismatch -> HTTP 200',
    step1Meta: 'Remote server replaced the file while the download was paused.',
    step2Status: 'Splicing Halted',
    step2Ok: false,
    step2Meta: 'Refuses to stitch new bytes onto old v1 chunks.',
    step3Status: 'validator_changed',
    step3Ok: false,
    step3Meta: 'Surfaces clear validator_changed warning in Queue & Manager.',
    step4Code: 'Explicit user Restart action',
    step4Meta: 'Never silently corrupts or silently restarts behind your back.',
    outcomeTitle: 'Honest, inspectable failure states',
    outcomeSub: 'Every edge case carries a typed ErrorCode and direct UI action.',
    outcomeBadge: 'Typed code: validator_changed',
  },
];

export function CrashRecoveryFlow(): React.ReactElement {
  const [activeId, setActiveId] = useState<FaultScenario['id']>('normal');
  const cur = SCENARIOS.find((s) => s.id === activeId) ?? SCENARIOS[0]!;

  return (
    <div className="flow-shell">
      <div className="flow-controls" role="group" aria-label="Simulate download reliability scenarios">
        {SCENARIOS.map((item) => {
          const active = item.id === activeId;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setActiveId(item.id)}
              className={`flow-chip ${active ? 'is-active' : ''}`}
            >
              <AppIcon name={item.icon} size={16} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={cur.id}
          initial={{ opacity: 0.4, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0.4, y: -4 }}
          transition={{ duration: 0.18 }}
        >
          <div className="flow-stage">
            <div className="flow-node">
              <div className="flow-node-top">
                <span className="flow-step-num mono">01</span>
                <span className="flow-node-title">Network / Event</span>
              </div>
              <code className="flow-code">{cur.step1Code}</code>
              <p className="flow-node-meta">{cur.step1Meta}</p>
            </div>

            <div className={`flow-connector ${cur.step2Ok ? '' : 'is-warn'}`} aria-hidden="true">
              <AppIcon name="ph:arrow-right-bold" size={16} />
            </div>

            <div className={`flow-node ${cur.step2Ok ? 'is-ok' : 'is-warn'}`}>
              <div className="flow-node-top">
                <span className="flow-step-num mono">02</span>
                <span className="flow-node-title">OPFS Staging</span>
              </div>
              <span className={`flow-status-pill ${cur.step2Ok ? 'pill-safe' : 'pill-warn'}`}>
                <AppIcon name={cur.step2Ok ? 'ph:hard-drives-duotone' : 'ph:warning-duotone'} size={14} />
                <span>{cur.step2Status}</span>
              </span>
              <p className="flow-node-meta">{cur.step2Meta}</p>
            </div>

            <div className={`flow-connector ${cur.step3Ok ? '' : 'is-warn'}`} aria-hidden="true">
              <AppIcon name="ph:arrow-right-bold" size={16} />
            </div>

            <div className={`flow-node ${cur.step3Ok ? 'is-ok' : 'is-warn'}`}>
              <div className="flow-node-top">
                <span className="flow-step-num mono">03</span>
                <span className="flow-node-title">Integrity Check</span>
              </div>
              <span className={`flow-status-pill ${cur.step3Ok ? 'pill-safe' : 'pill-warn'}`}>
                <AppIcon name={cur.step3Ok ? 'ph:shield-check-duotone' : 'ph:prohibit-bold'} size={14} />
                <span>{cur.step3Status}</span>
              </span>
              <p className="flow-node-meta">{cur.step3Meta}</p>
            </div>

            <div className="flow-connector" aria-hidden="true">
              <AppIcon name="ph:arrow-right-bold" size={16} />
            </div>

            <div className="flow-node is-ok">
              <div className="flow-node-top">
                <span className="flow-step-num mono">04</span>
                <span className="flow-node-title">Strict Journal</span>
              </div>
              <code className="flow-code">{cur.step4Code}</code>
              <p className="flow-node-meta">{cur.step4Meta}</p>
            </div>
          </div>

          <div className="flow-outcome-bar">
            <div className="flow-outcome-left">
              <span className="flow-outcome-icon" aria-hidden="true">
                <AppIcon name="ph:database-duotone" size={19} />
              </span>
              <div>
                <strong>{cur.outcomeTitle}</strong>
                <span>{cur.outcomeSub}</span>
              </div>
            </div>
            <span className="flow-outcome-badge mono">{cur.outcomeBadge}</span>
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
