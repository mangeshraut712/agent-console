import Link from "next/link";

export default function NotFound() {
  return (
    <section aria-labelledby="missing-title" style={{ maxWidth: 680, margin: "12vh auto", padding: "2rem", textAlign: "left" }}>
      <p style={{ color: "var(--accent)", font: "600 14px ui-monospace, monospace" }}>Incident Desk / 404</p>
      <h1 id="missing-title" style={{ fontFamily: "inherit", fontSize: "clamp(2.3rem, 6vw, 4rem)", lineHeight: 1.05, margin: "1rem 0" }}>
        Unknown route
      </h1>
      <p style={{ lineHeight: 1.6 }}>This address does not point to a workspace. Return to the desk to open an investigation.</p>
      <Link href="/" style={{ display: "inline-block", marginTop: 24, padding: "14px 20px", background: "var(--accent)", color: "#fff", borderRadius: 6 }}>
        Return to Incident Desk
      </Link>
    </section>
  );
}
