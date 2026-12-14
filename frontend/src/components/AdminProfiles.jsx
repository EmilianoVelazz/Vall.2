import { useEffect, useRef, useState } from 'react';
import { apiGet, apiPost } from '../api/client.js';
import './AdminProfiles.css';

const date = value => value ? new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : 'Sin registro';
const EMPTY_NEW_USER = { email: '', displayName: '', password: '', confirmation: '' };

export default function AdminProfiles() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(false);
  const [newUser, setNewUser] = useState(EMPTY_NEW_USER);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const resetForm = useRef(null);
  const createForm = useRef(null);

  useEffect(() => { if (selected) resetForm.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [selected]);
  useEffect(() => { if (creating) createForm.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [creating]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    apiGet('/api/admin/profiles', { signal: controller.signal }).then(({ ok, data }) => {
      if (!ok || !data.success) throw Error(data.error || 'No se pudieron cargar los perfiles.');
      setRows(data.profiles || []);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  function select(row) {
    setCreating(false);
    setSelected(row);
    setPassword('');
    setConfirmation('');
    setError('');
    setNotice('');
  }

  function openCreate() {
    setSelected(null);
    setCreating(prev => !prev);
    setNewUser(EMPTY_NEW_USER);
    setError('');
    setNotice('');
  }

  async function save(event) {
    event.preventDefault();
    if (saving || !selected) return;
    if (password.length < 8 || new TextEncoder().encode(password).length > 72) return setError('Usa al menos 8 caracteres y hasta 72 bytes.');
    if (password !== confirmation) return setError('Las contraseñas no coinciden.');
    setSaving(true); setError(''); setNotice('');
    try {
      const { ok, data } = await apiPost(`/api/admin/profiles/${selected.id}/password`, { newPassword: password });
      if (!ok || !data.success) throw Error(data.error || 'No se pudo confirmar el cambio.');
      setNotice(`Contraseña actualizada para ${selected.email}. Ya puede iniciar sesión con su nueva contraseña.`);
      setSelected(null); setPassword(''); setConfirmation(''); setRevision(value => value + 1);
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  async function createAccount(event) {
    event.preventDefault();
    if (saving) return;
    const cleanEmail = newUser.email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      return setError('Escribe un correo electrónico válido.');
    }
    if (newUser.password.length < 8 || new TextEncoder().encode(newUser.password).length > 72) {
      return setError('La contraseña debe tener al menos 8 caracteres y hasta 72 bytes.');
    }
    if (newUser.password !== newUser.confirmation) {
      return setError('Las contraseñas no coinciden.');
    }
    setSaving(true); setError(''); setNotice('');
    try {
      const { ok, data } = await apiPost('/api/admin/profiles', {
        email: cleanEmail,
        displayName: newUser.displayName.trim(),
        password: newUser.password,
      });
      if (!ok || !data.success) throw Error(data.error || 'No se pudo crear la cuenta.');
      setNotice(`Cuenta creada para ${data.profile?.email || cleanEmail}. Ya puede iniciar sesión.`);
      setCreating(false);
      setNewUser(EMPTY_NEW_USER);
      setRevision(value => value + 1);
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  async function toggleStatus(row) {
    if (saving || row.role !== 'user') return;
    const nextActive = !row.active;
    setSaving(true); setError(''); setNotice('');
    try {
      const { ok, data } = await apiPost(`/api/admin/profiles/${row.id}/status`, { active: nextActive });
      if (!ok || !data.success) throw Error(data.error || 'No se pudo actualizar el estado de la cuenta.');
      setNotice(nextActive
        ? `Cuenta ${row.email} reactivada correctamente.`
        : `Cuenta ${row.email} desactivada. Su acceso quedó bloqueado.`);
      setRevision(value => value + 1);
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  }

  return <section className="ap-profiles" aria-label="Gestión de perfiles">
    <div className="ap-intro">
      <div><h3>Cuentas de la plataforma</h3><p>Crea perfiles nuevos, administra su estado activo o restablece el acceso de una cuenta.</p></div>
      <div className="ap-actions">
        <button className="ac-btn" type="button" disabled={loading || saving} onClick={openCreate}>
          {creating ? 'Cerrar alta' : 'Nueva cuenta'}
        </button>
        <button className="ac-btn ac-btn-secondary" type="button" disabled={loading || saving} onClick={() => setRevision(value => value + 1)}>Actualizar</button>
      </div>
    </div>
    {loading && <p role="status">Consultando perfiles…</p>}
    {error && <p className="ap-error" role="alert">{error}</p>}
    {notice && <p className="ap-notice" role="status">{notice}</p>}
    {creating && <form ref={createForm} className="ap-reset" onSubmit={createAccount} aria-label="Crear nueva cuenta">
      <h3>Crear nueva cuenta de usuario</h3>
      <p>La cuenta se crea activa con rol de usuario estándar y podrá iniciar sesión de inmediato.</p>
      <label className="ac-field">Correo electrónico<input type="email" autoComplete="off" maxLength={120} required value={newUser.email} onChange={e => setNewUser(prev => ({ ...prev, email: e.target.value }))} disabled={saving} /></label>
      <label className="ac-field">Nombre para mostrar (opcional)<input type="text" maxLength={80} value={newUser.displayName} onChange={e => setNewUser(prev => ({ ...prev, displayName: e.target.value }))} disabled={saving} /></label>
      <label className="ac-field">Contraseña inicial<input type="password" autoComplete="new-password" minLength={8} required value={newUser.password} onChange={e => setNewUser(prev => ({ ...prev, password: e.target.value }))} disabled={saving} /></label>
      <label className="ac-field">Confirmar contraseña<input type="password" autoComplete="new-password" minLength={8} required value={newUser.confirmation} onChange={e => setNewUser(prev => ({ ...prev, confirmation: e.target.value }))} disabled={saving} /></label>
      <div className="ap-actions">
        <button className="ac-btn" disabled={saving}>{saving ? 'Creando…' : 'Crear cuenta'}</button>
        <button className="ac-btn ac-btn-secondary" type="button" disabled={saving} onClick={openCreate}>Cancelar</button>
      </div>
    </form>}
    {!loading && !rows.length && !error && <p>No hay perfiles disponibles.</p>}
    {!!rows.length && <div className="ap-table-wrap" tabIndex={0} role="region" aria-label="Tabla de perfiles"><table><caption>{rows.length} cuentas guardadas</caption><thead><tr><th scope="col">Perfil</th><th scope="col">Estado</th><th scope="col">Último acceso</th><th scope="col">Contraseña</th><th scope="col">Acción</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
      <th scope="row"><strong>{row.display_name || row.email}</strong><span>{row.email}</span><small>{row.role === 'admin' ? 'Administrador' : 'Usuario'}</small></th>
      <td data-label="Estado">{row.active ? 'Activo' : 'Inactivo'}</td><td data-label="Último acceso">{date(row.last_login_at)}</td><td data-label="Contraseña">{row.role === 'admin' ? 'Configuración del despliegue' : row.password_changed_at ? `Actualizada: ${date(row.password_changed_at)}` : 'Credencial existente'}</td>
      <td data-label="Acción">{row.role === 'user' ? <div className="ap-actions">
        <button className="ac-btn ac-btn-secondary" type="button" disabled={saving} onClick={() => select(row)}>Restablecer acceso</button>
        <button className="ac-btn ac-btn-secondary" type="button" disabled={saving} onClick={() => toggleStatus(row)}>{row.active ? 'Desactivar' : 'Activar'}</button>
      </div> : <span>Acceso principal</span>}</td>
    </tr>)}</tbody></table></div>}
    {selected && <form ref={resetForm} className="ap-reset" onSubmit={save} aria-label={`Restablecer acceso de ${selected.email}`}>
      <h3>Restablecer acceso</h3><p>{selected.email}</p><p>La contraseña actual se conservará hasta que guardes la nueva. Esta acción no elimina el perfil ni sus informes.</p>
      <label className="ac-field">Nueva contraseña<input type="password" autoComplete="new-password" minLength={8} required value={password} onChange={e => setPassword(e.target.value)} disabled={saving} /></label>
      <label className="ac-field">Confirmar nueva contraseña<input type="password" autoComplete="new-password" minLength={8} required value={confirmation} onChange={e => setConfirmation(e.target.value)} disabled={saving} /></label>
      <div className="ap-actions"><button className="ac-btn" disabled={saving}>{saving ? 'Guardando…' : 'Guardar nueva contraseña'}</button><button className="ac-btn ac-btn-secondary" type="button" disabled={saving} onClick={() => select(null)}>Cancelar</button></div>
    </form>}
  </section>;
}
