import './WindowControls.css';

function WindowControls() {
  return (
    <div className="window-controls">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Minimize"
        title="Minimize"
        onClick={() => window.electronAPI.minimize()}
      >
        <span className="window-control-hitbox" aria-hidden="true">➖</span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Maximize or restore"
        title="Maximize or restore"
        onClick={() => window.electronAPI.maximize()}
      >
        <span className="window-control-hitbox" aria-hidden="true">🔲</span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close"
        title="Close"
        className="close"
        onClick={() => window.electronAPI.close()}
      >
        <span className="window-control-hitbox" aria-hidden="true">❌</span>
      </button>
    </div>
  );
}

export default WindowControls;
