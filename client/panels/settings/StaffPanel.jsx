/**
 * Staff logins (#/settings/staff), moved out of the old single-file admin with the same behaviour:
 * add a login, rename it by clicking the name, set a password, change the rank, delete (owner only).
 */
import { useCallback, useEffect, useState } from 'react';
import { useT } from '../../i18n/index.js';

const API = '/api/cms';
const RANKS = ['employee', 'writer', 'member'];

/**
 * StaffPanel: the site's staff logins.
 * @param {object} props
 * @param {() => object} props.authHeaders
 * @param {boolean} props.loading
 * @param {(busy: boolean) => void} props.setLoading
 * @param {boolean} props.canDelete only the owner may delete logins
 * @param {boolean} props.showRanks ranks are on for this site
 */
export function StaffPanel({ authHeaders, loading, setLoading, canDelete, showRanks }) {
  const { t, fmt } = useT();
  const [users, setUsers] = useState([]);
  const [userForm, setUserForm] = useState({ username: '', password: '', rank: 'employee' });
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState('');
  const [editPassword, setEditPassword] = useState('');

  const fetchUsers = useCallback(async () => {
    const res = await fetch(`${API}/admin/users`, { headers: authHeaders() });
    if (!res.ok) return;
    setUsers(await res.json());
  }, [authHeaders]);
  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  const handleAddUser = async (e) => {
    e.preventDefault();
    if (!userForm.username.trim() || !userForm.password) return;
    setLoading(true);
    try {
      const res = await fetch(`${API}/admin/users`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(userForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || t('staff.createFailed'));
        return;
      }
      setUserForm({ username: '', password: '', rank: 'employee' });
      fetchUsers();
    }
    finally {
      setLoading(false);
    }
  };

  const handleUpdateUser = async (id, newUsername, newPassword, newRank) => {
    setLoading(true);
    try {
      const body = {};
      if (newUsername !== undefined && newUsername !== null) body.username = newUsername;
      if (newPassword !== undefined && newPassword !== '') body.password = newPassword;
      if (newRank !== undefined) body.rank = newRank;
      const res = await fetch(`${API}/admin/users/${id}`, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.message || t('staff.updateFailed'));
        return;
      }
      setEditingId(null);
      setEditPassword('');
      fetchUsers();
    }
    finally {
      setLoading(false);
    }
  };

  const handleDeleteUser = async (id) => {
    if (!confirm(t('staff.confirmDelete'))) return;
    setLoading(true);
    try {
      const res = await fetch(`${API}/admin/users/${id}`, { method: 'DELETE', headers: authHeaders() });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.message || t('staff.deleteFailed'));
        return;
      }
      fetchUsers();
    }
    finally {
      setLoading(false);
    }
  };

  const startEdit = (user) => {
    setEditingId(user.id);
    setEditName(user.username);
    setEditPassword('');
  };
  const saveName = (user) => {
    const v = editName.trim();
    if (v && v !== user.username) handleUpdateUser(user.id, v);
  };
  const rankOptions = RANKS.map((rank) => <option key={rank} value={rank}>{t(`rank.${rank}`)}</option>);

  return (
    <div className="max-w-4xl">
      <h2 className="text-lg font-semibold text-[#1a1c1e] mb-1">{t('settings.staff')}</h2>
      <p className="text-gray-400 text-sm mb-6">
        {t('staff.intro')}
        {showRanks ? ` ${t('staff.ranksHelp')}` : ''}
        {users.length ? ` ${t('staff.count', { count: users.length })}.` : ''}
      </p>
      <div className="rounded-xl bg-[#2a2a2a] border border-white/10 p-6 mb-8">
        <h3 className="text-lg font-medium text-white mb-4">{t('staff.add')}</h3>
        <form onSubmit={handleAddUser} className="flex flex-wrap gap-4 items-end">
          <div>
            <label htmlFor="staff-new-username" className="block text-xs text-gray-400 mb-1">{t('login.username')}</label>
            <input id="staff-new-username" type="text" value={userForm.username} onChange={(e) => setUserForm((f) => ({ ...f, username: e.target.value }))} className="px-4 py-2 rounded-lg bg-[#1a1a1a] border border-white/20 text-white placeholder-gray-500 w-56 max-w-full" />
          </div>
          <div>
            <label htmlFor="staff-new-password" className="block text-xs text-gray-400 mb-1">{t('login.password')}</label>
            <input id="staff-new-password" type="password" value={userForm.password} onChange={(e) => setUserForm((f) => ({ ...f, password: e.target.value }))} className="px-4 py-2 rounded-lg bg-[#1a1a1a] border border-white/20 text-white placeholder-gray-500 w-48 max-w-full" />
          </div>
          {showRanks && (
            <div>
              <label htmlFor="staff-new-rank" className="block text-xs text-gray-400 mb-1">{t('staff.rank')}</label>
              <select id="staff-new-rank" value={userForm.rank || 'employee'} onChange={(e) => setUserForm((f) => ({ ...f, rank: e.target.value }))} className="px-4 py-2 rounded-lg bg-[#1a1a1a] border border-white/20 text-white">
                {rankOptions}
              </select>
            </div>
          )}
          <button type="submit" disabled={loading || !userForm.username.trim() || !userForm.password} className="px-4 py-2 rounded-lg bg-[#FF5B00] text-white font-medium hover:bg-[#e55200] disabled:opacity-50">{t('staff.add')}</button>
        </form>
      </div>
      <div className="rounded-xl bg-[#2a2a2a] border border-white/10 overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-white/10">
              <th className="px-4 py-3 text-gray-400 font-medium">{t('login.username')}</th>
              {showRanks && <th className="px-4 py-3 text-gray-400 font-medium">{t('staff.rank')}</th>}
              <th className="px-4 py-3 text-gray-400 font-medium">{t('staff.created')}</th>
              <th className="px-4 py-3 text-gray-400 font-medium w-48">{t('staff.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-b border-white/5">
                <td className="px-4 py-3 text-white">
                  {editingId === u.id ? (
                    <input
                      type="text"
                      aria-label={t('login.username')}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onBlur={() => {
                        saveName(u);
                        setEditingId(null);
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                      className="px-2 py-1 rounded bg-[#1a1a1a] border border-white/20 text-white w-48"
                    />
                  ) : (
                    <button type="button" onClick={() => startEdit(u)} className="cursor-pointer hover:underline text-left">{u.username}</button>
                  )}
                </td>
                {showRanks && (
                  <td className="px-4 py-3">
                    <select aria-label={t('staff.rank')} value={u.rank || 'employee'} onChange={(e) => handleUpdateUser(u.id, undefined, undefined, e.target.value)} className="px-2 py-1 rounded bg-[#1a1a1a] border border-white/20 text-white text-sm">
                      {rankOptions}
                    </select>
                  </td>
                )}
                <td className="px-4 py-3 text-gray-400 text-sm">{fmt.date(u.createdAt)}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    {editingId === u.id ? (
                      <>
                        <input type="password" aria-label={t('password.new')} placeholder={t('password.new')} value={editPassword} onChange={(e) => setEditPassword(e.target.value)} className="px-2 py-1 rounded bg-[#1a1a1a] border border-white/20 text-white w-32 text-sm" />
                        <button type="button" onClick={() => editPassword && handleUpdateUser(u.id, null, editPassword)} className="text-xs px-2 py-1 rounded bg-[#FF5B00] text-white">{t('staff.setPassword')}</button>
                        <button type="button" onClick={() => { setEditingId(null); setEditPassword(''); }} className="text-gray-400 hover:text-white text-xs">{t('common.cancel')}</button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => startEdit(u)} className="text-xs text-[#FF5B00] hover:underline">{t('staff.edit')}</button>
                        {canDelete && <button type="button" onClick={() => handleDeleteUser(u.id)} className="text-xs text-red-400 hover:underline">{t('staff.delete')}</button>}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {users.length === 0 && <p className="px-4 py-8 text-gray-400 text-center">{t('staff.empty')}</p>}
      </div>
    </div>
  );
}
