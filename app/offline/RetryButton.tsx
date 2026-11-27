"use client";

import { useEffect, useState } from "react";

/** A link, so it still works if this page's scripts never loaded; with them, it shows that the tap landed */
export default function RetryButton() {
  const [trying, setTrying] = useState(false);
  // Still here after a while (the page came back from the back/forward cache, or nothing answered): ready again
  useEffect(() => {
    if (!trying) return;
    const t = setTimeout(() => setTrying(false), 8000);
    return () => clearTimeout(t);
  }, [trying]);
  return (
    <a
      href="/"
      role="button"
      aria-disabled={trying}
      className={`btn ${trying ? "pointer-events-none opacity-50" : ""}`}
      onClick={(e) => {
        e.preventDefault();
        if (trying) return;
        setTrying(true);
        window.location.replace("/");
      }}
    >
      {trying ? "Trying…" : "Try again"}
    </a>
  );
}
