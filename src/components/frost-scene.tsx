"use client";

import Image from "next/image";
import { useState, type CSSProperties } from "react";
import { Pause, Play, Snowflake } from "lucide-react";

export function FrostScene() {
  const [paused, setPaused] = useState(false);

  return (
    <div className={`frost-scene${paused ? " motion-paused" : ""}`}>
      <div className="frost-orbit frost-orbit-one" aria-hidden="true" />
      <div className="frost-orbit frost-orbit-two" aria-hidden="true" />
      <div className="frost-art">
        <Image src="/brand/banner.jpg" alt="Vxeze Hub True v2 — Ganyu, surrounded by clouds and ice-blue crystals" width={1024} height={682} priority sizes="(max-width: 900px) 100vw, 600px" />
        <div className="frost-art-shine" aria-hidden="true" />
      </div>
      <div className="frost-snow" aria-hidden="true">
        {Array.from({ length: 22 }, (_, i) => (
          <span key={i} style={{ "--x": `${(i * 37 + 11) % 100}%`, "--delay": `${-i * 0.8}s`, "--duration": `${9 + i % 7}s`, "--size": `${2 + i % 4}px` } as CSSProperties} />
        ))}
      </div>
      <div className="frost-crystal" aria-hidden="true">
        <Image src="/brand/logo.jpg" alt="" width={92} height={92} />
      </div>
      <div className="frost-caption"><Snowflake size={15} /><span>A little frost. A lot of possibility.</span></div>
      <button type="button" className="frost-pause" onClick={() => setPaused(!paused)} aria-label={paused ? "Play decorative animation" : "Pause decorative animation"} aria-pressed={paused}>
        {paused ? <Play size={14} /> : <Pause size={14} />}
      </button>
    </div>
  );
}
