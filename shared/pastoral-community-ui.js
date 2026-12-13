/**
 * pastoral-community-ui.js
 * Módulo UI desacoplado para Vista 5: Comunidad Pastoral
 * (Grupos, Personas con seguimiento sacramental/retiros, Asistencia y Finanzas/Colectas).
 */
(function (global) {
  'use strict';

  const SACRAMENT_OPTIONS = ['Bautismo', 'Primera Comunión', 'Confirmación', 'Matrimonio', 'En Catequesis', 'Acólito / Coro'];

  function createController(deps = {}) {
    const {
      getState,
      escapeHtml,
      escapeCsv,
      formatDateYMD,
      showToast,
      openGenericModal,
      openConfirmModal,
      persistData,
      markDeleted,
      recordUndoDelete,
      renderDashboard,
      downloadBlob,
      exportPrintAreaToPdf
    } = deps;

    let currentCommunitySubview = 'groups'; // groups | persons | attendance | finance
    let activePersonQuickFilter = 'all';
    let activeFinanceCategoryFilter = 'all';

    function renderCommunity() {
      const state = getState();
      if (!Array.isArray(state.attendance)) state.attendance = [];
      if (!Array.isArray(state.finance)) state.finance = [];

      const searchVal = (document.getElementById('community-search-input')?.value || '').toLowerCase().trim();
      const groupsCountElem = document.getElementById('count-groups');
      const personsCountElem = document.getElementById('count-persons');
      const attCountElem = document.getElementById('count-attendance');
      const finCountElem = document.getElementById('count-finance');
      const createBtn = document.getElementById('btn-create-community-item');
      const btnLabel = document.getElementById('btn-create-community-label');

      if (groupsCountElem) groupsCountElem.textContent = (state.groups || []).length;
      if (personsCountElem) personsCountElem.textContent = (state.persons || []).length;
      if (attCountElem) attCountElem.textContent = state.attendance.length;
      if (finCountElem) finCountElem.textContent = state.finance.length;

      const labelMap = {
        groups: 'Nuevo Grupo',
        persons: 'Nueva Persona',
        attendance: 'Pasar Lista',
        finance: 'Nuevo Movimiento'
      };
      const permMap = {
        groups: 'groups',
        persons: 'persons',
        attendance: 'attendance',
        finance: 'finance'
      };
      if (btnLabel) {
        btnLabel.textContent = labelMap[currentCommunitySubview] || 'Nuevo Registro';
      }
      if (createBtn) {
        createBtn.setAttribute('data-requires-edit', permMap[currentCommunitySubview] || 'groups');
      }

      const groupsView = document.getElementById('community-subview-groups');
      const personsView = document.getElementById('community-subview-persons');
      const attendanceView = document.getElementById('community-subview-attendance');
      const financeView = document.getElementById('community-subview-finance');

      if (groupsView) groupsView.style.display = currentCommunitySubview === 'groups' ? 'block' : 'none';
      if (personsView) personsView.style.display = currentCommunitySubview === 'persons' ? 'block' : 'none';
      if (attendanceView) attendanceView.style.display = currentCommunitySubview === 'attendance' ? 'block' : 'none';
      if (financeView) financeView.style.display = currentCommunitySubview === 'finance' ? 'block' : 'none';

      if (currentCommunitySubview === 'groups') {
        renderGroups(searchVal);
      } else if (currentCommunitySubview === 'persons') {
        renderPersons(searchVal);
      } else if (currentCommunitySubview === 'attendance') {
        renderAttendanceView(searchVal);
      } else if (currentCommunitySubview === 'finance') {
        renderFinanceView(searchVal);
      }
    }

    function renderGroups(searchVal) {
      const state = getState();
      const container = document.getElementById('groups-container');
      if (!container) return;

      let list = state.groups || [];
      if (searchVal) {
        list = list.filter((g) =>
          (g.name || '').toLowerCase().includes(searchVal) ||
          (g.leader || '').toLowerCase().includes(searchVal) ||
          (g.description || '').toLowerCase().includes(searchVal)
        );
      }

      if (list.length === 0) {
        container.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:30px; color:var(--text-muted);">No hay grupos pastorales registrados</div>';
        return;
      }

      container.innerHTML = list.map((g) => `
        <div class="community-card" data-group-id="${escapeHtml(g.id)}">
          <div class="community-card-header">
            <h4 class="community-name">${escapeHtml(g.name)}</h4>
            <div style="display:flex; gap:4px;">
              <button class="btn btn-icon btn-ghost btn-sm edit-group-btn" aria-label="Editar grupo ${escapeHtml(g.name)}" title="Editar">
                <svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
              </button>
              <button class="btn btn-icon btn-ghost btn-sm delete-group-btn" aria-label="Eliminar grupo ${escapeHtml(g.name)}" title="Eliminar">
                <svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
              </button>
            </div>
          </div>
          ${g.leader ? `<div class="community-role">Coordinador: ${escapeHtml(g.leader)}</div>` : ''}
          ${g.meetingSchedule ? `<div class="community-detail-line"><strong>Horario / Reuniones:</strong> ${escapeHtml(g.meetingSchedule)}</div>` : ''}
          ${g.description ? `<p class="community-detail-line">${escapeHtml(g.description)}</p>` : ''}
          ${g.members ? `<div class="community-detail-line" style="color:var(--text-muted); font-size:0.75rem; margin-top:8px;">Integrantes: ${escapeHtml(g.members)}</div>` : ''}
        </div>
      `).join('');

      container.querySelectorAll('.edit-group-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.closest('.community-card').dataset.groupId;
          const g = state.groups.find((x) => x.id === id);
          if (g) openGroupEditorModal(g);
        });
      });

      container.querySelectorAll('.delete-group-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.closest('.community-card').dataset.groupId;
          openConfirmModal({
            title: 'Eliminar Grupo',
            message: '¿Deseas eliminar este grupo pastoral de la comunidad?',
            confirmText: 'Eliminar',
            confirmBtnClass: 'btn-danger',
            onConfirm: () => {
              const idx = state.groups.findIndex((x) => x.id === id);
              const snapshot = idx !== -1 ? state.groups[idx] : null;
              markDeleted(id);
              state.groups = state.groups.filter((x) => x.id !== id);
              persistData();
              if (window.pastoralFirebase && typeof window.pastoralFirebase.pushState === 'function') {
                window.pastoralFirebase.pushState(state, true);
              }
              renderCommunity();
              renderDashboard();
              if (snapshot) recordUndoDelete('groups', snapshot, idx, snapshot.name || 'Grupo');
              else showToast('Grupo eliminado', 'info');
            }
          });
        });
      });
    }

    function renderPersons(searchVal) {
      const state = getState();
      const container = document.getElementById('persons-container');
      if (!container) return;

      let list = state.persons || [];
      if (activePersonQuickFilter === 'pending-confirmacion') {
        list = list.filter((p) => !(Array.isArray(p.sacraments) && p.sacraments.includes('Confirmación')));
      } else if (activePersonQuickFilter === 'pending-comunion') {
        list = list.filter((p) => !(Array.isArray(p.sacraments) && p.sacraments.includes('Primera Comunión')));
      } else if (activePersonQuickFilter === 'no-retreat-auth') {
        list = list.filter((p) => !p.retreatAuthorization);
      } else if (activePersonQuickFilter === 'has-medical') {
        list = list.filter((p) => Boolean(p.medicalNotes && String(p.medicalNotes).trim()));
      }

      if (searchVal) {
        list = list.filter((p) =>
          (p.name || '').toLowerCase().includes(searchVal) ||
          (p.role || '').toLowerCase().includes(searchVal) ||
          (p.group || '').toLowerCase().includes(searchVal) ||
          (p.contact || '').toLowerCase().includes(searchVal) ||
          (p.sacramentNotes || '').toLowerCase().includes(searchVal) ||
          (p.medicalNotes || '').toLowerCase().includes(searchVal) ||
          (Array.isArray(p.sacraments) ? p.sacraments.join(' ').toLowerCase().includes(searchVal) : false)
        );
      }

      if (list.length === 0) {
        container.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:30px; color:var(--text-muted);">No hay personas que coincidan con el filtro actual</div>';
        return;
      }

      container.innerHTML = list.map((p) => {
        const hasMed = Boolean(p.medicalNotes && String(p.medicalNotes).trim());
        const retreatBadgesHtml = (p.retreatAuthorization || p.emergencyContact || hasMed) ? `
          <div class="person-retreat-badges">
            ${p.retreatAuthorization
              ? '<span class="retreat-badge retreat-badge-ok">✓ Autorización retiro</span>'
              : '<span class="retreat-badge retreat-badge-warn">Pend. autorización</span>'}
            ${hasMed ? `<span class="retreat-badge retreat-badge-med" title="${escapeHtml(p.medicalNotes)}">⚕ Notas médicas</span>` : ''}
          </div>
        ` : '';
        return `
        <div class="community-card" data-person-id="${escapeHtml(p.id)}">
          <div class="community-card-header">
            <h4 class="community-name">${escapeHtml(p.name)}</h4>
            <div style="display:flex; gap:4px;">
              <button class="btn btn-icon btn-ghost btn-sm edit-person-btn" aria-label="Editar persona ${escapeHtml(p.name)}" title="Editar">
                <svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
              </button>
              <button class="btn btn-icon btn-ghost btn-sm delete-person-btn" aria-label="Eliminar persona ${escapeHtml(p.name)}" title="Eliminar">
                <svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
              </button>
            </div>
          </div>
          ${p.role ? `<div class="community-role">${escapeHtml(p.role)}</div>` : ''}
          ${p.group ? `<div class="community-detail-line"><strong>Grupo:</strong> ${escapeHtml(p.group)}</div>` : ''}
          ${p.contact ? `<div class="community-detail-line"><strong>Contacto:</strong> ${escapeHtml(p.contact)}</div>` : ''}
          ${p.emergencyContact ? `<div class="community-detail-line"><strong>Emergencia:</strong> ${escapeHtml(p.emergencyContact)}</div>` : ''}
          ${Array.isArray(p.sacraments) && p.sacraments.length > 0 ? `<div class="sacraments-chips">${p.sacraments.map((sc) => `<span class="sacrament-badge">${escapeHtml(sc)}</span>`).join('')}</div>` : ''}
          ${p.sacramentNotes ? `<div class="community-detail-line" style="font-size:0.78rem;"><strong>Sacramentos:</strong> ${escapeHtml(p.sacramentNotes)}</div>` : ''}
          ${retreatBadgesHtml}
          ${p.notes ? `<div class="community-detail-line" style="color:var(--text-muted); font-size:0.75rem;">${escapeHtml(p.notes)}</div>` : ''}
        </div>
      `;
      }).join('');

      container.querySelectorAll('.edit-person-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.closest('.community-card').dataset.personId;
          const p = state.persons.find((x) => x.id === id);
          if (p) openPersonEditorModal(p);
        });
      });

      container.querySelectorAll('.delete-person-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.closest('.community-card').dataset.personId;
          openConfirmModal({
            title: 'Eliminar Persona',
            message: '¿Deseas eliminar a esta persona del directorio pastoral?',
            confirmText: 'Eliminar',
            confirmBtnClass: 'btn-danger',
            onConfirm: () => {
              const idx = state.persons.findIndex((x) => x.id === id);
              const snapshot = idx !== -1 ? state.persons[idx] : null;
              markDeleted(id);
              state.persons = state.persons.filter((x) => x.id !== id);
              persistData();
              if (window.pastoralFirebase && typeof window.pastoralFirebase.pushState === 'function') {
                window.pastoralFirebase.pushState(state, true);
              }
              renderCommunity();
              renderDashboard();
              if (snapshot) recordUndoDelete('persons', snapshot, idx, snapshot.name || 'Persona');
              else showToast('Registro eliminado', 'info');
            }
          });
        });
      });
    }

    function openGroupEditorModal(group = null) {
      const state = getState();
      const isEdit = group && group.id;
      openGenericModal({
        title: isEdit ? 'Editar Grupo Pastoral' : 'Nuevo Grupo Pastoral',
        bodyHtml: `
          <div class="form-group">
            <label for="modal-g-name">Nombre del Grupo:</label>
            <input type="text" id="modal-g-name" value="${escapeHtml(group ? group.name : '')}" placeholder="ej: Grupo Juvenil Santo Domingo">
          </div>
          <div class="form-group">
            <label for="modal-g-leader">Coordinador / Responsable:</label>
            <input type="text" id="modal-g-leader" value="${escapeHtml(group ? group.leader : '')}" placeholder="ej: Prof. Ignacio">
          </div>
          <div class="form-group">
            <label for="modal-g-desc">Misión y Propósito:</label>
            <textarea id="modal-g-desc" rows="3" placeholder="Objetivos pastorales, días de reunión...">${escapeHtml(group ? group.description : '')}</textarea>
          </div>
          <div class="form-group">
            <label for="modal-g-members">Integrantes / Lista:</label>
            <input type="text" id="modal-g-members" value="${escapeHtml(group ? group.members : '')}" placeholder="Cantidad o nombres">
          </div>
          <div class="form-group">
            <label for="modal-g-schedule">Horario / Frecuencia de Reuniones:</label>
            <input type="text" id="modal-g-schedule" value="${escapeHtml(group ? (group.meetingSchedule || '') : '')}" placeholder="ej: Viernes 15:30 &bull; Asistencia quincenal">
          </div>
        `,
        onSave: () => {
          const name = document.getElementById('modal-g-name').value.trim();
          const leader = document.getElementById('modal-g-leader').value.trim();
          const description = document.getElementById('modal-g-desc').value.trim();
          const members = document.getElementById('modal-g-members').value.trim();
          const meetingSchedule = document.getElementById('modal-g-schedule')?.value.trim() || '';

          if (!name) {
            showToast('El nombre del grupo es obligatorio.', 'warning');
            return false;
          }

          if (isEdit) {
            const idx = state.groups.findIndex((g) => g.id === group.id);
            if (idx !== -1) {
              state.groups[idx] = { ...state.groups[idx], name, leader, description, members, meetingSchedule, updatedAt: new Date().toISOString() };
            }
          } else {
            state.groups.push({
              id: 'g_' + Date.now(),
              name, leader, description, members, meetingSchedule,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            });
          }

          persistData();
          renderCommunity();
          renderDashboard();
          showToast(isEdit ? 'Grupo actualizado' : 'Grupo registrado', 'success');
          return true;
        }
      });
    }

    function openPersonEditorModal(person = null) {
      const state = getState();
      const isEdit = person && person.id;
      const currentSacraments = Array.isArray(person?.sacraments) ? person.sacraments : [];
      openGenericModal({
        title: isEdit ? 'Editar Ficha de Persona' : 'Nueva Persona en Comunidad',
        bodyHtml: `
          <div class="form-group">
            <label for="modal-p-name">Nombre y Apellido:</label>
            <input type="text" id="modal-p-name" value="${escapeHtml(person ? person.name : '')}" placeholder="ej: María González">
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label for="modal-p-role">Rol Pastoral:</label>
              <input type="text" id="modal-p-role" value="${escapeHtml(person ? person.role : '')}" placeholder="ej: Catequista, Acólito, Docente">
            </div>
            <div class="form-group">
              <label for="modal-p-group">Grupo de Pertenencia:</label>
              <input type="text" id="modal-p-group" value="${escapeHtml(person ? person.group : '')}" placeholder="ej: Coro, Pastoral Juvenil">
            </div>
          </div>
          <div class="form-group">
            <label for="modal-p-contact">Contacto (Teléfono o Correo):</label>
            <input type="text" id="modal-p-contact" value="${escapeHtml(person ? person.contact : '')}" placeholder="ej: maria@colegio.cl | +56 9 ...">
          </div>
          <div class="form-group">
            <label>Seguimiento Sacramental / Catequesis:</label>
            <div class="sacrament-checkboxes">
              ${SACRAMENT_OPTIONS.map((opt) => `
                <label class="sacrament-chk-label">
                  <input type="checkbox" class="modal-p-sacrament-chk" value="${escapeHtml(opt)}" ${currentSacraments.includes(opt) ? 'checked' : ''}>
                  <span>${escapeHtml(opt)}</span>
                </label>
              `).join('')}
            </div>
          </div>
          <div class="form-group">
            <label for="modal-p-sacrament-notes">Fechas / Parroquia de Sacramentos (opcional):</label>
            <input type="text" id="modal-p-sacrament-notes" value="${escapeHtml(person ? (person.sacramentNotes || '') : '')}" placeholder="ej: Bautismo 2015 Parroquia San José · Confirmación Nov 2026">
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label for="modal-p-emergency">Contacto de Emergencia (Retiros):</label>
              <input type="text" id="modal-p-emergency" value="${escapeHtml(person ? (person.emergencyContact || '') : '')}" placeholder="Nombre apoderado y teléfono">
            </div>
            <div class="form-group">
              <label for="modal-p-medical">Alergias / Notas Médicas:</label>
              <input type="text" id="modal-p-medical" value="${escapeHtml(person ? (person.medicalNotes || '') : '')}" placeholder="ej: Alergia penicilina, asma...">
            </div>
          </div>
          <div class="checkbox-row" style="margin-bottom:12px;">
            <label class="custom-checkbox">
              <input type="checkbox" id="modal-p-retreat-auth" ${person && person.retreatAuthorization ? 'checked' : ''}>
              <span class="checkmark"></span>
              <span>Autorización firmada para retiros y convivencias</span>
            </label>
          </div>
          <div class="form-group">
            <label for="modal-p-notes">Notas Pastorales:</label>
            <textarea id="modal-p-notes" rows="2" placeholder="Observaciones, talentos particulares, disponibilidad...">${escapeHtml(person ? person.notes : '')}</textarea>
          </div>
        `,
        onSave: () => {
          const name = document.getElementById('modal-p-name').value.trim();
          const role = document.getElementById('modal-p-role').value.trim();
          const group = document.getElementById('modal-p-group').value.trim();
          const contact = document.getElementById('modal-p-contact').value.trim();
          const sacramentNotes = document.getElementById('modal-p-sacrament-notes')?.value.trim() || '';
          const emergencyContact = document.getElementById('modal-p-emergency')?.value.trim() || '';
          const medicalNotes = document.getElementById('modal-p-medical')?.value.trim() || '';
          const retreatAuthorization = Boolean(document.getElementById('modal-p-retreat-auth')?.checked);
          const notes = document.getElementById('modal-p-notes').value.trim();
          const sacraments = Array.from(document.querySelectorAll('.modal-p-sacrament-chk:checked')).map((el) => el.value);

          if (!name) {
            showToast('El nombre es obligatorio.', 'warning');
            return false;
          }

          if (isEdit) {
            const idx = state.persons.findIndex((p) => p.id === person.id);
            if (idx !== -1) {
              state.persons[idx] = {
                ...state.persons[idx],
                name, role, group, contact, sacramentNotes, emergencyContact, medicalNotes, retreatAuthorization, notes, sacraments,
                updatedAt: new Date().toISOString()
              };
            }
          } else {
            state.persons.push({
              id: 'p_' + Date.now(),
              name, role, group, contact, sacramentNotes, emergencyContact, medicalNotes, retreatAuthorization, notes, sacraments,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            });
          }

          persistData();
          renderCommunity();
          renderDashboard();
          showToast(isEdit ? 'Persona actualizada' : 'Persona agregada', 'success');
          return true;
        }
      });
    }

    function renderAttendanceView(searchVal) {
      const state = getState();
      const summaryBar = document.getElementById('attendance-summary-bar');
      const sessionsContainer = document.getElementById('attendance-sessions-container');
      const statsContainer = document.getElementById('attendance-person-stats-container');
      if (!sessionsContainer || !window.PastoralAttendance) return;

      const allSessions = Array.isArray(state.attendance) ? state.attendance : [];
      let filtered = [...allSessions].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      if (searchVal) {
        filtered = filtered.filter((s) =>
          (s.title || '').toLowerCase().includes(searchVal) ||
          (s.groupName || '').toLowerCase().includes(searchVal) ||
          (s.date || '').toLowerCase().includes(searchVal) ||
          (s.records || []).some((r) => (r.name || '').toLowerCase().includes(searchVal))
        );
      }

      const totalSessions = filtered.length;
      const avgRate = totalSessions > 0
        ? Math.round(filtered.reduce((acc, s) => acc + window.PastoralAttendance.computeSessionSummary(s).ratePct, 0) / totalSessions)
        : 0;
      const totalChecks = filtered.reduce((acc, s) => acc + (Array.isArray(s.records) ? s.records.length : 0), 0);

      if (summaryBar) {
        summaryBar.innerHTML = `
          <div class="community-kpi-card">
            <span class="community-kpi-label">Sesiones registradas</span>
            <span class="community-kpi-value">${totalSessions}</span>
          </div>
          <div class="community-kpi-card">
            <span class="community-kpi-label">Asistencia promedio</span>
            <span class="community-kpi-value kpi-positive">${avgRate}%</span>
          </div>
          <div class="community-kpi-card">
            <span class="community-kpi-label">Registros totales</span>
            <span class="community-kpi-value">${totalChecks}</span>
          </div>
        `;
      }

      if (filtered.length === 0) {
        sessionsContainer.innerHTML = '<div style="grid-column:1/-1; text-align:center; padding:30px; color:var(--text-muted);">No hay sesiones de asistencia registradas. Pulsa «Pasar Lista» para crear la primera.</div>';
      } else {
        sessionsContainer.innerHTML = filtered.map((s) => {
          const sum = window.PastoralAttendance.computeSessionSummary(s);
          return `
            <div class="community-card" data-att-id="${escapeHtml(s.id)}">
              <div class="community-card-header">
                <h4 class="community-name">${escapeHtml(s.title)}</h4>
                <div style="display:flex; gap:4px;">
                  <button class="btn btn-icon btn-ghost btn-sm edit-att-btn" aria-label="Editar asistencia ${escapeHtml(s.title)}" title="Editar">
                    <svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                  </button>
                  <button class="btn btn-icon btn-ghost btn-sm delete-att-btn" aria-label="Eliminar asistencia ${escapeHtml(s.title)}" title="Eliminar">
                    <svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
                  </button>
                </div>
              </div>
              <div class="community-role">${escapeHtml(s.groupName)} &bull; ${escapeHtml(s.date)}</div>
              <div class="attendance-pill-row">
                <span class="att-pill">Presentes: ${sum.present}</span>
                <span class="att-pill">Tarde: ${sum.late}</span>
                <span class="att-pill">Ausentes: ${sum.absent}</span>
                <span class="att-pill">Justif.: ${sum.excused}</span>
                <span class="att-pill"><strong>${sum.ratePct}%</strong></span>
              </div>
              ${s.notes ? `<div class="community-detail-line" style="color:var(--text-muted); font-size:0.78rem; margin-top:8px;">${escapeHtml(s.notes)}</div>` : ''}
            </div>
          `;
        }).join('');

        sessionsContainer.querySelectorAll('.edit-att-btn').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.closest('.community-card').dataset.attId;
            const found = state.attendance.find((x) => x.id === id);
            if (found) openAttendanceSessionModal(found);
          });
        });

        sessionsContainer.querySelectorAll('.delete-att-btn').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.closest('.community-card').dataset.attId;
            openConfirmModal({
              title: 'Eliminar Sesión de Asistencia',
              message: '¿Deseas eliminar este registro de asistencia?',
              confirmText: 'Eliminar',
              confirmBtnClass: 'btn-danger',
              onConfirm: () => {
                const idx = state.attendance.findIndex((x) => x.id === id);
                const snapshot = idx !== -1 ? state.attendance[idx] : null;
                markDeleted(id);
                state.attendance = state.attendance.filter((x) => x.id !== id);
                persistData();
                if (window.pastoralFirebase && typeof window.pastoralFirebase.pushState === 'function') {
                  window.pastoralFirebase.pushState(state, true);
                }
                renderCommunity();
                if (snapshot) recordUndoDelete('attendance', snapshot, idx, snapshot.title || 'Asistencia');
                else showToast('Sesión eliminada', 'info');
              }
            });
          });
        });
      }

      if (statsContainer) {
        const personStats = window.PastoralAttendance.computePersonAttendanceStats(filtered, state.persons || []).slice(0, 12);
        if (personStats.length === 0) {
          statsContainer.innerHTML = '';
        } else {
          statsContainer.innerHTML = `
            <div class="settings-card">
              <h3 class="settings-card-title">Porcentaje de Asistencia por Participante</h3>
              <div class="backups-table-container">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Participante</th>
                      <th>Sesiones</th>
                      <th>Presente / Tarde</th>
                      <th>Ausente</th>
                      <th class="text-right">Asistencia</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${personStats.map((st) => `
                      <tr>
                        <td><strong>${escapeHtml(st.name)}</strong>${st.group ? ` <small style="color:var(--text-muted);">(${escapeHtml(st.group)})</small>` : ''}</td>
                        <td>${st.total}</td>
                        <td>${st.present} P / ${st.late} T</td>
                        <td>${st.absent} A (${st.excused} J)</td>
                        <td class="text-right"><strong>${st.ratePct}%</strong></td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          `;
        }
      }
    }

    function openAttendanceSessionModal(session = null) {
      if (!window.PastoralAttendance) return;
      const state = getState();
      const isEdit = Boolean(session && session.id);
      const todayStr = formatDateYMD(new Date());
      const groups = state.groups || [];
      const persons = state.persons || [];

      let workingRecords = isEdit && Array.isArray(session.records)
        ? session.records.map((r) => ({ ...r }))
        : persons.map((p) => ({ personId: p.id, name: p.name, status: 'present' }));

      const groupOptionsHtml = [
        '<option value="">Todos los grupos / General</option>',
        ...groups.map((g) => `<option value="${escapeHtml(g.name)}" ${session?.groupName === g.name ? 'selected' : ''}>${escapeHtml(g.name)}</option>`)
      ].join('');

      openGenericModal({
        title: isEdit ? 'Editar Asistencia' : 'Pasar Lista — Nueva Sesión',
        bodyHtml: `
          <div class="form-row-2">
            <div class="form-group">
              <label for="modal-att-date">Fecha:</label>
              <input type="date" id="modal-att-date" value="${escapeHtml(session?.date || todayStr)}">
            </div>
            <div class="form-group">
              <label for="modal-att-group">Grupo Pastoral:</label>
              <select id="modal-att-group">${groupOptionsHtml}</select>
            </div>
          </div>
          <div class="form-group">
            <label for="modal-att-title">Título de la Sesión / Catequesis:</label>
            <input type="text" id="modal-att-title" value="${escapeHtml(session?.title || '')}" placeholder="ej: Catequesis Confirmación #4">
          </div>
          <div class="form-group">
            <label>Lista de Participantes (P = Presente · T = Tarde · A = Ausente · J = Justificado):</label>
            <div class="att-roll-list" id="modal-att-roll-list"></div>
            <div class="input-with-button" style="margin-top:8px;">
              <input type="text" id="modal-att-quick-name" placeholder="Agregar participante rápido...">
              <button type="button" class="btn btn-sm btn-secondary" id="modal-att-add-person-btn">+ Añadir</button>
            </div>
          </div>
          <div class="form-group">
            <label for="modal-att-notes">Observaciones (opcional):</label>
            <textarea id="modal-att-notes" rows="2" placeholder="Notas del encuentro...">${escapeHtml(session?.notes || '')}</textarea>
          </div>
        `,
        onSave: () => {
          const date = document.getElementById('modal-att-date')?.value || todayStr;
          const groupName = document.getElementById('modal-att-group')?.value || 'General';
          const title = (document.getElementById('modal-att-title')?.value || '').trim() || `Encuentro ${groupName}`;
          const notes = (document.getElementById('modal-att-notes')?.value || '').trim();
          const normalized = window.PastoralAttendance.normalizeAttendanceSession({
            id: isEdit ? session.id : undefined,
            date,
            groupName,
            title,
            notes,
            records: workingRecords,
            createdAt: isEdit ? session.createdAt : undefined,
            updatedAt: new Date().toISOString()
          });

          if (!Array.isArray(state.attendance)) state.attendance = [];
          if (isEdit) {
            const idx = state.attendance.findIndex((x) => x.id === session.id);
            if (idx !== -1) state.attendance[idx] = normalized;
          } else {
            state.attendance.unshift(normalized);
          }

          persistData();
          renderCommunity();
          showToast(isEdit ? 'Asistencia actualizada' : 'Asistencia guardada', 'success');
          return true;
        }
      });

      const rollContainer = document.getElementById('modal-att-roll-list');
      const groupSelect = document.getElementById('modal-att-group');
      const quickInput = document.getElementById('modal-att-quick-name');
      const quickBtn = document.getElementById('modal-att-add-person-btn');

      const renderRollList = () => {
        if (!rollContainer) return;
        if (workingRecords.length === 0) {
          rollContainer.innerHTML = '<div style="text-align:center; padding:14px; color:var(--text-muted); font-size:0.84rem;">Sin participantes aún. Agrega nombres abajo o registra personas en el Directorio.</div>';
          return;
        }
        const statuses = ['present', 'late', 'absent', 'excused'];
        rollContainer.innerHTML = workingRecords.map((rec, idx) => `
          <div class="att-roll-row" data-rec-idx="${idx}">
            <span class="att-roll-name">${escapeHtml(rec.name)}</span>
            <div class="att-roll-controls">
              ${statuses.map((st) => {
                const meta = window.PastoralAttendance.STATUS_META[st];
                return `<button type="button" class="att-status-btn ${rec.status === st ? 'active' : ''}" data-idx="${idx}" data-status="${st}" title="${escapeHtml(meta.label)}">${escapeHtml(meta.short)}</button>`;
              }).join('')}
            </div>
          </div>
        `).join('');

        rollContainer.querySelectorAll('.att-status-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            const rIdx = parseInt(btn.dataset.idx, 10);
            if (workingRecords[rIdx]) {
              workingRecords[rIdx].status = btn.dataset.status;
              renderRollList();
            }
          });
        });
      };

      groupSelect?.addEventListener('change', () => {
        if (isEdit) return;
        const gName = groupSelect.value.trim().toLowerCase();
        const matched = gName
          ? persons.filter((p) => (p.group || '').toLowerCase().includes(gName))
          : persons;
        workingRecords = (matched.length > 0 ? matched : persons).map((p) => ({
          personId: p.id,
          name: p.name,
          status: 'present'
        }));
        renderRollList();
      });

      quickBtn?.addEventListener('click', () => {
        const n = (quickInput?.value || '').trim();
        if (!n) return;
        workingRecords.push({ personId: '', name: n, status: 'present' });
        quickInput.value = '';
        renderRollList();
      });

      renderRollList();
    }

    function renderFinanceView(searchVal) {
      const state = getState();
      const kpiContainer = document.getElementById('finance-summary-cards');
      const listContainer = document.getElementById('finance-entries-container');
      if (!listContainer || !window.PastoralFinance) return;

      const allEntries = Array.isArray(state.finance) ? state.finance : [];
      let filtered = [...allEntries].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      if (activeFinanceCategoryFilter && activeFinanceCategoryFilter !== 'all') {
        filtered = filtered.filter((e) => e.category === activeFinanceCategoryFilter);
      }
      if (searchVal) {
        filtered = filtered.filter((e) =>
          (e.activity || '').toLowerCase().includes(searchVal) ||
          (e.description || '').toLowerCase().includes(searchVal) ||
          (e.category || '').toLowerCase().includes(searchVal) ||
          (e.responsible || '').toLowerCase().includes(searchVal)
        );
      }

      const summary = window.PastoralFinance.computeFinanceSummary(filtered);
      if (kpiContainer) {
        kpiContainer.innerHTML = `
          <div class="community-kpi-card">
            <span class="community-kpi-label">Ingresos totales</span>
            <span class="community-kpi-value kpi-positive">${escapeHtml(window.PastoralFinance.formatCurrencyAmount(summary.totalIncome))}</span>
          </div>
          <div class="community-kpi-card">
            <span class="community-kpi-label">Egresos totales</span>
            <span class="community-kpi-value kpi-negative">${escapeHtml(window.PastoralFinance.formatCurrencyAmount(summary.totalExpense))}</span>
          </div>
          <div class="community-kpi-card">
            <span class="community-kpi-label">Saldo / Balance</span>
            <span class="community-kpi-value ${summary.balance < 0 ? 'kpi-negative' : 'kpi-positive'}">${escapeHtml(window.PastoralFinance.formatCurrencyAmount(summary.balance, { signed: true }))}</span>
          </div>
        `;
      }

      if (filtered.length === 0) {
        listContainer.innerHTML = '<div style="text-align:center; padding:30px; color:var(--text-muted);">No hay movimientos registrados. Pulsa «Nuevo Movimiento» para registrar un ingreso o egreso.</div>';
        return;
      }

      listContainer.innerHTML = filtered.map((e) => {
        const isExpense = e.type === 'expense';
        const formattedAmt = window.PastoralFinance.formatCurrencyAmount(isExpense ? -e.amount : e.amount, { signed: true });
        return `
          <div class="finance-entry-row" data-fin-id="${escapeHtml(e.id)}">
            <div class="finance-entry-main">
              <div class="finance-entry-title">${escapeHtml(e.activity || e.category)} ${e.description ? `&bull; <span style="font-weight:400;">${escapeHtml(e.description)}</span>` : ''}</div>
              <div class="finance-entry-meta">${escapeHtml(e.date)} &bull; ${escapeHtml(e.category)}${e.responsible ? ` &bull; Resp: ${escapeHtml(e.responsible)}` : ''}</div>
            </div>
            <div class="finance-entry-right">
              <span class="finance-amount-badge ${isExpense ? 'finance-amount-expense' : 'finance-amount-income'}">${escapeHtml(formattedAmt)}</span>
              <button class="btn btn-icon btn-ghost btn-sm edit-fin-btn" aria-label="Editar movimiento ${escapeHtml(e.activity || e.category)}" title="Editar">
                <svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
              </button>
              <button class="btn btn-icon btn-ghost btn-sm delete-fin-btn" aria-label="Eliminar movimiento ${escapeHtml(e.activity || e.category)}" title="Eliminar">
                <svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
              </button>
            </div>
          </div>
        `;
      }).join('');

      listContainer.querySelectorAll('.edit-fin-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.closest('.finance-entry-row').dataset.finId;
          const found = state.finance.find((x) => x.id === id);
          if (found) openFinanceEntryModal(found);
        });
      });

      listContainer.querySelectorAll('.delete-fin-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.closest('.finance-entry-row').dataset.finId;
          openConfirmModal({
            title: 'Eliminar Movimiento Financiero',
            message: '¿Deseas eliminar este ingreso/egreso del registro pastoral?',
            confirmText: 'Eliminar',
            confirmBtnClass: 'btn-danger',
            onConfirm: () => {
              const idx = state.finance.findIndex((x) => x.id === id);
              const snapshot = idx !== -1 ? state.finance[idx] : null;
              markDeleted(id);
              state.finance = state.finance.filter((x) => x.id !== id);
              persistData();
              if (window.pastoralFirebase && typeof window.pastoralFirebase.pushState === 'function') {
                window.pastoralFirebase.pushState(state, true);
              }
              renderCommunity();
              if (snapshot) recordUndoDelete('finance', snapshot, idx, snapshot.activity || snapshot.category || 'Movimiento');
              else showToast('Movimiento eliminado', 'info');
            }
          });
        });
      });
    }

    function openFinanceEntryModal(entry = null) {
      if (!window.PastoralFinance) return;
      const state = getState();
      const isEdit = Boolean(entry && entry.id);
      const todayStr = formatDateYMD(new Date());
      const catOptions = window.PastoralFinance.FINANCE_CATEGORIES
        .map((c) => `<option value="${escapeHtml(c)}" ${entry?.category === c ? 'selected' : ''}>${escapeHtml(c)}</option>`)
        .join('');

      openGenericModal({
        title: isEdit ? 'Editar Movimiento' : 'Nuevo Movimiento — Finanzas / Colectas',
        bodyHtml: `
          <div class="form-row-2">
            <div class="form-group">
              <label for="modal-fin-type">Tipo de Movimiento:</label>
              <select id="modal-fin-type">
                <option value="income" ${!entry || entry.type !== 'expense' ? 'selected' : ''}>Ingreso / Colecta (+)</option>
                <option value="expense" ${entry?.type === 'expense' ? 'selected' : ''}>Egreso / Gasto (-)</option>
              </select>
            </div>
            <div class="form-group">
              <label for="modal-fin-date">Fecha:</label>
              <input type="date" id="modal-fin-date" value="${escapeHtml(entry?.date || todayStr)}">
            </div>
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label for="modal-fin-category">Categoría:</label>
              <select id="modal-fin-category">${catOptions}</select>
            </div>
            <div class="form-group">
              <label for="modal-fin-amount">Monto:</label>
              <input type="number" id="modal-fin-amount" min="0" step="any" value="${entry ? escapeHtml(String(entry.amount)) : ''}" placeholder="ej: 25000">
            </div>
          </div>
          <div class="form-group">
            <label for="modal-fin-activity">Actividad / Campaña:</label>
            <input type="text" id="modal-fin-activity" value="${escapeHtml(entry?.activity || '')}" placeholder="ej: Retiro Confirmación, Campaña Navidad">
          </div>
          <div class="form-group">
            <label for="modal-fin-responsible">Responsable:</label>
            <input type="text" id="modal-fin-responsible" value="${escapeHtml(entry?.responsible || state.settings?.pastorName || '')}" placeholder="ej: Prof. Ignacio">
          </div>
          <div class="form-group">
            <label for="modal-fin-desc">Descripción / Comprobante:</label>
            <textarea id="modal-fin-desc" rows="2" placeholder="Detalle del aporte o gasto...">${escapeHtml(entry?.description || '')}</textarea>
          </div>
        `,
        onSave: () => {
          const amount = window.PastoralFinance.parsePositiveAmount(document.getElementById('modal-fin-amount')?.value);
          if (amount <= 0) {
            showToast('Ingresa un monto mayor a cero.', 'warning');
            return false;
          }
          const normalized = window.PastoralFinance.normalizeFinanceEntry({
            id: isEdit ? entry.id : undefined,
            type: document.getElementById('modal-fin-type')?.value || 'income',
            date: document.getElementById('modal-fin-date')?.value || todayStr,
            category: document.getElementById('modal-fin-category')?.value || 'Otro',
            activity: document.getElementById('modal-fin-activity')?.value || '',
            responsible: document.getElementById('modal-fin-responsible')?.value || '',
            description: document.getElementById('modal-fin-desc')?.value || '',
            amount,
            createdAt: isEdit ? entry.createdAt : undefined,
            updatedAt: new Date().toISOString()
          });

          if (!Array.isArray(state.finance)) state.finance = [];
          if (isEdit) {
            const idx = state.finance.findIndex((x) => x.id === entry.id);
            if (idx !== -1) state.finance[idx] = normalized;
          } else {
            state.finance.unshift(normalized);
          }

          persistData();
          renderCommunity();
          showToast(isEdit ? 'Movimiento actualizado' : 'Movimiento registrado', 'success');
          return true;
        }
      });
    }

    function bindEvents() {
      document.querySelectorAll('#community-subview-tabs .filter-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
          document.querySelectorAll('#community-subview-tabs .filter-tab').forEach((t) => t.classList.remove('active'));
          tab.classList.add('active');
          currentCommunitySubview = tab.dataset.subview;
          renderCommunity();
        });
      });

      document.querySelectorAll('#persons-quick-filters .filter-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('#persons-quick-filters .filter-tab').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          activePersonQuickFilter = btn.dataset.personFilter || 'all';
          renderCommunity();
        });
      });

      document.getElementById('finance-category-filter')?.addEventListener('change', (e) => {
        activeFinanceCategoryFilter = e.target.value || 'all';
        renderCommunity();
      });

      document.getElementById('community-search-input')?.addEventListener('input', () => renderCommunity());

      document.getElementById('btn-create-community-item')?.addEventListener('click', () => {
        if (currentCommunitySubview === 'groups') {
          openGroupEditorModal();
        } else if (currentCommunitySubview === 'persons') {
          openPersonEditorModal();
        } else if (currentCommunitySubview === 'attendance') {
          openAttendanceSessionModal();
        } else if (currentCommunitySubview === 'finance') {
          openFinanceEntryModal();
        }
      });

      document.getElementById('community-export-csv-btn')?.addEventListener('click', () => {
        const state = getState();
        if (currentCommunitySubview === 'attendance' && window.PastoralAttendance) {
          const csv = window.PastoralAttendance.buildAttendanceCsv(state.attendance || []);
          downloadBlob(csv, 'asistencia-pastoral.csv', 'text/csv;charset=utf-8;');
          showToast('Asistencia exportada a CSV', 'success');
          return;
        }
        if (currentCommunitySubview === 'finance' && window.PastoralFinance) {
          const csv = window.PastoralFinance.buildFinanceCsv(state.finance || []);
          downloadBlob(csv, 'finanzas-pastoral.csv', 'text/csv;charset=utf-8;');
          showToast('Finanzas exportadas a CSV', 'success');
          return;
        }

        let csv = '\uFEFFTipo,Nombre,Rol o Coordinador,Grupo o Integrantes,Contacto,Sacramentos,Autorización Retiro,Emergencia,Notas Médicas,Notas\n';
        (state.groups || []).forEach((g) => {
          csv += `"Grupo","${escapeCsv(g.name)}","${escapeCsv(g.leader)}","${escapeCsv(g.members)}","","","","","","${escapeCsv(g.description)}"\n`;
        });
        (state.persons || []).forEach((p) => {
          const sacs = Array.isArray(p.sacraments) ? p.sacraments.join(' | ') : '';
          csv += `"Persona","${escapeCsv(p.name)}","${escapeCsv(p.role)}","${escapeCsv(p.group)}","${escapeCsv(p.contact)}","${escapeCsv(sacs)}","${p.retreatAuthorization ? 'Sí' : 'No'}","${escapeCsv(p.emergencyContact)}","${escapeCsv(p.medicalNotes)}","${escapeCsv(p.notes)}"\n`;
        });

        downloadBlob(csv, 'comunidad-pastoral.csv', 'text/csv;charset=utf-8;');
        showToast('Directorio exportado a CSV', 'success');
      });

      document.getElementById('community-export-pdf-btn')?.addEventListener('click', async () => {
        const state = getState();
        if (currentCommunitySubview === 'attendance' && window.PastoralAttendance) {
          const sessions = state.attendance || [];
          if (sessions.length === 0) {
            showToast('No hay sesiones de asistencia para exportar', 'info');
            return;
          }
          const html = window.PastoralAttendance.buildAttendancePrintHtml(sessions, {
            schoolName: state.settings?.schoolName || 'Pastoral'
          });
          await exportPrintAreaToPdf(html, 'asistencia-pastoral.pdf', 'PDF de asistencia generado');
          return;
        }
        if (currentCommunitySubview === 'finance' && window.PastoralFinance) {
          const entries = state.finance || [];
          if (entries.length === 0) {
            showToast('No hay movimientos financieros para exportar', 'info');
            return;
          }
          const html = window.PastoralFinance.buildFinancePrintHtml(entries, {
            schoolName: state.settings?.schoolName || 'Pastoral'
          });
          await exportPrintAreaToPdf(html, 'finanzas-pastoral.pdf', 'PDF de finanzas generado');
          return;
        }

        const groups = state.groups || [];
        const persons = state.persons || [];
        if (groups.length === 0 && persons.length === 0) {
          showToast('No hay grupos ni personas registradas para exportar', 'info');
          return;
        }
        if (!window.PastoralExports) return;
        const html = window.PastoralExports.buildCommunityPrintHtml(groups, persons, {
          schoolName: state.settings?.schoolName || 'Pastoral'
        });
        await exportPrintAreaToPdf(html, 'directorio-comunidad.pdf', 'PDF de comunidad generado');
      });
    }

    return {
      renderCommunity,
      openGroupEditorModal,
      openPersonEditorModal,
      openAttendanceSessionModal,
      openFinanceEntryModal,
      bindEvents
    };
  }

  const PastoralCommunityUI = {
    SACRAMENT_OPTIONS,
    createController
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralCommunityUI;
  }
  if (global) {
    global.PastoralCommunityUI = PastoralCommunityUI;
  }
})(typeof window !== 'undefined' ? window : globalThis);
