// The browser blocks audio until a gesture, and a guest that paces itself on the play cursor
// (intro movies, mostly) sits frozen until then. The click itself is handled by the audio
// engine's window-wide gesture listeners.

import React from "react";
import s from "./SoundBlockedHint.module.css";

export const SoundBlockedHint: React.FC = () => (
    <button type="button" className={s["hint"]} data-touch-reserved="" onPointerDown={(e) => e.stopPropagation()}>
        Click to turn on sound. The game may stay frozen until you do.
    </button>
);
