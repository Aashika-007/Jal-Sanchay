import React from "react";
import Navbar from "../components/Navbar";
import Hero from "../components/Hero";
import About from "../components/About";
import FeatureCards from "../components/FeatureCards";
import Footer from "../components/Footer";
import "../styles/homepage.css";

// Team section
const teamMembers = [
  {
    initials: "RV",
    name: "Dr. Radhesyam Vaddi",
    role: "Investigator · Associate Professor",
    affiliation: "Dept. of AI, Siddhartha Academy of Higher Education, Vijayawada",
  },
  {
    initials: "VS",
    name: "Dr. Veeramallu Satya Sahithi",
    role: "Investigator · Assistant Professor",
    affiliation: "Dept. of AI, Siddhartha Academy of Higher Education, Vijayawada",
  },
  {
    initials: "HC",
    name: "Hemanth Cheepulla",
    role: "Project Associate",
    affiliation: "Dept. of AI, Siddhartha Academy of Higher Education, Vijayawada",
  },
  {
    initials: "MM",
    name: "Dr. MSR Murthy",
    role: "Academic Advisor",
    affiliation: "Siddhartha Academy of Higher Education, Vijayawada",
  },
];

function Team() {
  return (
    <section className="tech team" id="team">
      <div className="container">
        <div className="team-header">
          <h2 className="section-heading">Our Team</h2>
          <p className="team-subtitle">
            Principal investigators, domain scientists, and research contributors
            from SAHE Vijayawada and ISRO Bangalore.
          </p>
        </div>

        <div className="team-showcase">
          {/* Top Row — Horizontal Principal Lead Cards */}
          <div className="team-leads-row">
            <article className="team-lead-card">
              <div className="team-avatar">
                <img src="/SunithaManne.png" alt="Dr. Suneetha Manne" />
              </div>
              <div className="team-lead-body">
                <strong className="team-name">Dr. Suneetha Manne</strong>
                <span className="team-role-title">
                  Principal Investigator · Dean (Research, Development &amp; Technology)
                </span>
                <span className="team-affiliation">
                  Professor &amp; Head, Department of Artificial Intelligence
                  <br />
                  Siddhartha Academy of Higher Education, Vijayawada
                </span>
              </div>
            </article>

            <article className="team-lead-card">
              <div className="team-avatar">
                <img
                  src="/isro-sir.jpeg"
                  alt="Dr. Girish S Pujar"
                  style={{ transform: "scale(1.1)" }}
                />
              </div>
              <div className="team-lead-body">
                <strong className="team-name">Dr. Girish S Pujar</strong>
                <span className="team-role-title">
                  Indian Space Research Organisation (ISRO)
                </span>
                <span className="team-affiliation">Bangalore</span>
              </div>
            </article>
          </div>

          {/* Bottom Row — 4-Column Research Investigators & Advisors */}
          <div className="team-grid">
            {teamMembers.map((member) => (
              <article className="team-member-card" key={member.name}>
                <div className="team-monogram" aria-hidden="true">
                  {member.initials}
                </div>
                <div className="team-member-meta">
                  <strong className="team-name">{member.name}</strong>
                  <span className="team-role-title">{member.role}</span>
                  <span className="team-affiliation">{member.affiliation}</span>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

// Students marquee section
const students = [
  { name: "Pandu Ranga Tummuri", year: "4th year" },
  { name: "Praveen Devarakota", year: "4th year" },
  { name: "Bhimavarapu Aashika Reddy", year: "2nd year" },
  { name: "Shaik Khaja Fakhruddin", year: "2nd year" },
];

function Students() {
  // Duplicate for seamless loop
  const all = [...students, ...students];

  return (
    <section className="marquee-section">
      <div style={{ textAlign: "center", marginBottom: "32px" }}>
        <h2
          className="section-heading"
          style={{
            fontFamily: "Georgia, serif",
            color: "#061b32",
            fontSize: "clamp(1.4rem, 2.5vw, 2.2rem)",
            fontWeight: "700",
          }}
        >
          Student Contributors
        </h2>
      </div>
      <div style={{ overflow: "hidden" }}>
        <div className="marquee-track">
          {all.map((s, i) => (
            <div className="marquee-card" key={i}>
              <strong>
                {s.name} <small>({s.year})</small>
              </strong>
              <span>Department of Information Technology</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <Navbar />
      <main>
        <Hero />
        <section id="about">
          <div className="container intro">
            <div className="pond-visual">
              <div className="pond-badge">
                <b>Temporal intelligence</b>
                <span>Observe • Compare • Act</span>
              </div>
            </div>
            <div>
              <div className="section-tag">About Jal Sanchay</div>
              <h2 className="section-heading">A clearer view of every drop.</h2>
              <p className="section-copy">
                Jal Sanchay brings satellite imagery, GIS analysis and temporal
                monitoring into one evidence-led workspace. It helps research
                teams evaluate farm ponds, strengthen water conservation
                planning and measure the contribution of local interventions to
                National Development Mission and SDG outcomes.
              </p>
              <p className="section-copy">
                Built for rigorous local-scale impact evaluation, the platform
                turns complex spatial data into useful, traceable decisions.
              </p>
            </div>
          </div>
        </section>

        <hr
          style={{
            border: "none",
            borderTop: "2px solid #0b4d78",
            margin: "0 auto",
            width: "80%",
            opacity: 0.25,
          }}
        />

        <FeatureCards />
        <Team />
        <Students />
      </main>
      <Footer />
    </>
  );
}