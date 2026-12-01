export default function ReportLoadingState({
  variant = 'inline',
  message,
  detail = '',
  cards = 4,
  className = '',
  ariaBusy = true,
  paperTheme = false,
}) {
  const classes = [
    'inf-loader',
    `inf-loader--${variant}`,
    paperTheme ? 'inf-loader--paper' : '',
    className,
  ].filter(Boolean).join(' ');

  return (
    <div className={classes} role="status" aria-live="polite" aria-busy={ariaBusy || undefined}>
      <div className="inf-loader-bar" aria-hidden="true" />
      <div className="inf-loader-head">
        <span className="inf-orbit" aria-hidden="true">
          <span className="inf-orbit-ring" />
          <span className="inf-orbit-core" />
        </span>
        <div className="inf-loader-copy">
          <strong className="inf-loader-title">{message}</strong>
          {detail && <small className="inf-loader-detail">{detail}</small>}
        </div>
        <span className="inf-loader-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>

      {variant === 'cards' && (
        <div className="inf-skel-cards" aria-hidden="true">
          {Array.from({ length: cards }, (_, idx) => (
            <div key={idx} className="inf-skel-card" style={{ '--skel-delay': `${idx * 90}ms` }}>
              <div className="inf-skel-row">
                <span className="inf-skel inf-skel-chip" />
                <span className="inf-skel inf-skel-icon" />
              </div>
              <span className="inf-skel inf-skel-title" />
              <span className="inf-skel inf-skel-sub" />
              <span className="inf-skel inf-skel-pill" />
              <div className="inf-skel-foot">
                <span className="inf-skel inf-skel-meta" />
              </div>
            </div>
          ))}
        </div>
      )}

      {variant === 'document' && (
        <div className="inf-skel-doc" aria-hidden="true">
          <div className="inf-skel-doc-head">
            <span className="inf-skel inf-skel-kicker" />
            <span className="inf-skel inf-skel-h1" />
            <span className="inf-skel inf-skel-line" />
          </div>
          <div className="inf-skel-kpis">
            {Array.from({ length: 4 }, (_, idx) => (
              <div key={idx} className="inf-skel-kpi" style={{ '--skel-delay': `${idx * 80}ms` }}>
                <span className="inf-skel inf-skel-sub" />
                <span className="inf-skel inf-skel-num" />
                <span className="inf-skel inf-skel-chip" />
              </div>
            ))}
          </div>
          <div className="inf-skel-block">
            <span className="inf-skel inf-skel-line" />
            <span className="inf-skel inf-skel-line is-med" />
            <span className="inf-skel inf-skel-line is-short" />
          </div>
        </div>
      )}

      {variant === 'pdf' && (
        <div className="inf-skel-sheet" aria-hidden="true">
          <div className="inf-skel-scan" />
          <div className="inf-skel-sheet-top">
            <span className="inf-skel inf-skel-brand" />
            <span className="inf-skel inf-skel-chip" />
          </div>
          <span className="inf-skel inf-skel-h1" />
          <span className="inf-skel inf-skel-line is-med" />
          <div className="inf-skel-sheet-kpis">
            <span className="inf-skel inf-skel-sheet-box" />
            <span className="inf-skel inf-skel-sheet-box" />
            <span className="inf-skel inf-skel-sheet-box" />
          </div>
          <div className="inf-skel-sheet-chart">
            <span style={{ '--bar-h': '42%' }} />
            <span style={{ '--bar-h': '68%' }} />
            <span style={{ '--bar-h': '54%' }} />
            <span style={{ '--bar-h': '86%' }} />
            <span style={{ '--bar-h': '62%' }} />
            <span style={{ '--bar-h': '78%' }} />
          </div>
          <div className="inf-skel-sheet-lines">
            <span className="inf-skel inf-skel-line" />
            <span className="inf-skel inf-skel-line" />
            <span className="inf-skel inf-skel-line is-short" />
          </div>
        </div>
      )}
    </div>
  );
}
