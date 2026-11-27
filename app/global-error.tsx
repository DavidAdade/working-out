"use client";

// Last resort when the layout itself fails: no app styles are guaranteed here, so keep it plain.
export default function GlobalError() {
  return (
    <html lang="en">
      <head>
        {/* Follows the phone's light or dark setting, so it is never black text on a dark page */}
        <meta name="color-scheme" content="light dark" />
      </head>
      <body style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
        <h1>Something went wrong</h1>
        <p>Usually a dropped connection. Sets you ticked are kept on this phone.</p>
        {/* A full load: with no signal the service worker answers it with the offline page */}
        <button style={{ minHeight: 44, padding: "0 16px", fontSize: 16 }} onClick={() => window.location.replace("/")}>
          Try again
        </button>
      </body>
    </html>
  );
}
