'use client';

import Link from 'next/link';
import { MINI_APP_URL, TELEGRAM_URL, useSite } from './providers';
import { StoriesRow } from './stories';

function Card({ title, body, icon }: { title: string; body: string; icon: string }) {
  return (
    <article className="glass-card">
      <p className="card-icon" aria-hidden="true">
        {icon}
      </p>
      <h3>{title}</h3>
      <p className="muted">{body}</p>
    </article>
  );
}

export function HomeView() {
  const { t } = useSite();
  return (
    <>
      <section className="hero container">
        <p className="badge">{t('web.home.badge')}</p>
        <h1 className="hero-title">{t('web.home.title')}</h1>
        <p className="hero-subtitle">{t('web.home.subtitle')}</p>
        <div className="cta-row">
          <Link className="btn btn-primary btn-large" href="/register/">
            {t('web.home.ctaPrimary')}
          </Link>
          <a
            className="btn btn-ghost btn-large"
            href={TELEGRAM_URL}
            target="_blank"
            rel="noreferrer"
          >
            {t('web.common.telegram')}
          </a>
        </div>
        <p className="age-notice" role="note">
          {t('web.common.ageNotice')}
        </p>
        <p className="muted small">{t('web.common.freeBeta')}</p>
      </section>

      <StoriesRow />

      <section className="container section">
        <h2>{t('web.home.featuresTitle')}</h2>
        <div className="card-grid">
          <Card icon="◎" title={t('web.home.f1.title')} body={t('web.home.f1.body')} />
          <Card icon="♥" title={t('web.home.f2.title')} body={t('web.home.f2.body')} />
          <Card icon="✉" title={t('web.home.f3.title')} body={t('web.home.f3.body')} />
        </div>
        <p className="section-link">
          <Link href="/features/">{t('web.home.ctaSecondary')} →</Link>
        </p>
      </section>

      <section className="container section">
        <h2>{t('web.home.howTitle')}</h2>
        <ol className="steps">
          <li className="glass-card">
            <span className="step-number" aria-hidden="true">
              1
            </span>
            <h3>{t('web.home.step1.title')}</h3>
            <p className="muted">{t('web.home.step1.body')}</p>
          </li>
          <li className="glass-card">
            <span className="step-number" aria-hidden="true">
              2
            </span>
            <h3>{t('web.home.step2.title')}</h3>
            <p className="muted">{t('web.home.step2.body')}</p>
          </li>
          <li className="glass-card">
            <span className="step-number" aria-hidden="true">
              3
            </span>
            <h3>{t('web.home.step3.title')}</h3>
            <p className="muted">{t('web.home.step3.body')}</p>
          </li>
        </ol>
      </section>

      <section className="container section">
        <div className="glass-card wide-card">
          <h2>{t('web.home.safetyTitle')}</h2>
          <p className="muted">{t('web.home.safetyBody')}</p>
          <Link className="btn btn-ghost" href="/safety/">
            {t('web.home.safetyCta')}
          </Link>
        </div>
        <div className="glass-card wide-card">
          <h2>{t('web.home.betaTitle')}</h2>
          <p className="muted">{t('web.home.betaBody')}</p>
        </div>
      </section>

      <section className="container section final-cta">
        <h2>{t('web.home.finalTitle')}</h2>
        <p className="muted">{t('web.home.finalBody')}</p>
        <div className="cta-row">
          <a className="btn btn-primary btn-large" href={MINI_APP_URL}>
            {t('web.common.openApp')}
          </a>
          <Link className="btn btn-ghost btn-large" href="/register/">
            {t('web.home.ctaPrimary')}
          </Link>
        </div>
      </section>
    </>
  );
}

export function AboutView() {
  const { t } = useSite();
  return (
    <section className="container section page">
      <h1>{t('web.about.title')}</h1>
      <p className="lead">{t('web.about.body1')}</p>
      <p className="lead">{t('web.about.body2')}</p>
      <h2>{t('web.about.valuesTitle')}</h2>
      <div className="card-grid">
        <Card icon="♥" title={t('web.about.v1.title')} body={t('web.about.v1.body')} />
        <Card icon="◎" title={t('web.about.v2.title')} body={t('web.about.v2.body')} />
        <Card icon="✦" title={t('web.about.v3.title')} body={t('web.about.v3.body')} />
      </div>
      <div className="cta-row">
        <Link className="btn btn-primary" href="/register/">
          {t('web.home.ctaPrimary')}
        </Link>
        <a className="btn btn-ghost" href={TELEGRAM_URL} target="_blank" rel="noreferrer">
          {t('web.common.telegram')}
        </a>
      </div>
    </section>
  );
}

export function FeaturesView() {
  const { t } = useSite();
  const features = [
    { icon: '◎', title: 'web.features.discover.title', body: 'web.features.discover.body' },
    { icon: '♥', title: 'web.features.match.title', body: 'web.features.match.body' },
    { icon: '✉', title: 'web.features.chat.title', body: 'web.features.chat.body' },
    { icon: '✦', title: 'web.features.profile.title', body: 'web.features.profile.body' },
    { icon: '★', title: 'web.features.premium.title', body: 'web.features.premium.body' },
  ] as const;
  return (
    <section className="container section page">
      <h1>{t('web.features.title')}</h1>
      <p className="lead">{t('web.features.intro')}</p>
      <div className="card-grid">
        {features.map((feature) => (
          <Card
            key={feature.title}
            icon={feature.icon}
            title={t(feature.title)}
            body={t(feature.body)}
          />
        ))}
      </div>
      <p className="age-notice" role="note">
        {t('web.common.ageNotice')}
      </p>
      <div className="cta-row">
        <a className="btn btn-primary" href={MINI_APP_URL}>
          {t('web.common.openApp')}
        </a>
        <Link className="btn btn-ghost" href="/register/">
          {t('web.home.ctaPrimary')}
        </Link>
      </div>
    </section>
  );
}

export function SafetyView() {
  const { t } = useSite();
  const items = [
    { icon: '✓', title: 'web.safety.s1.title', body: 'web.safety.s1.body' },
    { icon: '⚑', title: 'web.safety.s2.title', body: 'web.safety.s2.body' },
    { icon: '⬢', title: 'web.safety.s3.title', body: 'web.safety.s3.body' },
    { icon: '◎', title: 'web.safety.s4.title', body: 'web.safety.s4.body' },
    { icon: '18+', title: 'web.safety.ageTitle', body: 'web.safety.ageBody' },
  ] as const;
  return (
    <section className="container section page">
      <h1>{t('web.safety.title')}</h1>
      <p className="lead">{t('web.safety.intro')}</p>
      <div className="card-grid">
        {items.map((item) => (
          <Card key={item.title} icon={item.icon} title={t(item.title)} body={t(item.body)} />
        ))}
      </div>
      <div className="glass-card wide-card">
        <p className="muted">{t('web.safety.note')}</p>
        <div className="cta-row">
          <Link className="btn btn-primary" href="/contact/">
            {t('web.nav.contact')}
          </Link>
          <a className="btn btn-ghost" href={TELEGRAM_URL} target="_blank" rel="noreferrer">
            {t('web.common.telegram')}
          </a>
        </div>
      </div>
    </section>
  );
}

export function FaqView() {
  const { t } = useSite();
  const faqs = [1, 2, 3, 4, 5, 6] as const;
  return (
    <section className="container section page narrow">
      <h1>{t('web.faq.title')}</h1>
      <div className="faq-list">
        {faqs.map((n) => (
          <details key={n} className="glass-card faq-item">
            <summary>{t(`web.faq.q${n}`)}</summary>
            <p className="muted">{t(`web.faq.a${n}`)}</p>
          </details>
        ))}
      </div>
      <div className="cta-row">
        <Link className="btn btn-primary" href="/contact/">
          {t('web.nav.contact')}
        </Link>
        <a className="btn btn-ghost" href={MINI_APP_URL}>
          {t('web.common.openApp')}
        </a>
      </div>
    </section>
  );
}
