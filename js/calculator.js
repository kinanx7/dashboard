let calculatorCatalog = null;
const calculatorDrafts = new Map();

function parseCalculatorDecimal(value, places, max) {
    const normalized = value.trim()
        .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
        .replace(/[٫,]/g, '.');
    if (normalized === '') return null;
    if (!new RegExp(`^(?:\\d+(?:\\.\\d{0,${places}})?|\\.\\d{1,${places}})$`).test(normalized)) return NaN;
    const [whole, fraction = ''] = normalized.split('.');
    const scaled = Number(whole || '0') * 10 ** places + Number(fraction.padEnd(places, '0'));
    return scaled <= max ? scaled : NaN;
}

function calculatorCurrency(halalas) {
    return new Intl.NumberFormat(currentAppLang, { style: 'currency', currency: 'SAR' }).format(halalas / 100);
}

function stopCalculatorCatalog(clearDrafts = false) {
    if (calculatorCatalog) calculatorCatalog.ref.off('value', calculatorCatalog.listener);
    calculatorCatalog = null;
    if (clearDrafts) calculatorDrafts.clear();
}

function renderCalculator() {
    if (!document.body.classList.contains('role-admin') || !document.getElementById('view-calculator')?.classList.contains('active-view')) {
        stopCalculatorCatalog();
        return;
    }
    if (calculatorCatalog?.companyId === currentCompany) {
        if (calculatorCatalog.lang !== currentAppLang) {
            calculatorCatalog.lang = currentAppLang;
            renderCalculatorRows();
        }
        return;
    }

    stopCalculatorCatalog();
    const ref = db.ref(`companies/${currentCompany}/calculatorItems`);
    const quantities = calculatorDrafts.get(currentCompany) || new Map();
    calculatorDrafts.set(currentCompany, quantities);
    const catalog = { companyId: currentCompany, lang: currentAppLang, ref, quantities, items: {}, ready: false };
    calculatorCatalog = catalog;
    catalog.listener = snapshot => {
        if (calculatorCatalog !== catalog) return;
        catalog.items = snapshot.val() || {};
        catalog.ready = true;
        renderCalculatorRows();
    };

    resetCalculatorForm();
    document.getElementById('calculator-copy-text').hidden = true;
    document.getElementById('calculator-copy-status').textContent = '';
    renderCalculatorRows();
    ref.on('value', catalog.listener, () => {
        if (calculatorCatalog !== catalog) return;
        catalog.ready = false;
        catalog.loadFailed = true;
        catalog.items = {};
        renderCalculatorRows();
    });
}

function renderCalculatorRows() {
    const catalog = calculatorCatalog;
    const list = document.getElementById('calculator-items');
    const empty = document.getElementById('calculator-empty');
    const template = document.getElementById('calculator-item-row');
    document.querySelector('#calculator-item-form button[type="submit"]').disabled = !catalog.ready || Boolean(catalog.saving);
    const rows = document.createDocumentFragment();

    for (const [id, item] of Object.entries(catalog.items)) {
        if (!item || typeof item.name !== 'string' || typeof item.unit !== 'string' || !Number.isSafeInteger(item.priceHalalas) || item.priceHalalas < 0 || item.priceHalalas > 99999999) continue;
        const row = template.content.firstElementChild.cloneNode(true);
        row.dataset.itemId = id;
        row.querySelector('[data-item-name]').textContent = item.name;
        row.querySelector('[data-item-unit]').textContent = item.unit;
        row.querySelector('[data-field-price]').textContent = t('calculator-unit-price');
        row.querySelector('[data-item-price]').textContent = calculatorCurrency(item.priceHalalas);
        row.querySelector('[data-field-quantity]').textContent = t('calculator-quantity');
        row.querySelector('[data-field-total]').textContent = t('calculator-line-total');

        const quantity = row.querySelector('[data-item-quantity]');
        quantity.value = catalog.quantities.get(id) || '';
        quantity.setAttribute('aria-label', `${t('calculator-quantity')} · ${item.name}`);
        quantity.addEventListener('input', () => {
            catalog.quantities.set(id, quantity.value);
            updateCalculatorTotal();
        });

        const edit = row.querySelector('[data-item-edit]');
        edit.textContent = t('calculator-edit');
        edit.addEventListener('click', () => editCalculatorItem(id));
        const remove = row.querySelector('[data-item-delete]');
        remove.textContent = t('btn-remove');
        remove.addEventListener('click', () => deleteCalculatorItem(id));
        rows.appendChild(row);
    }

    empty.hidden = rows.childElementCount > 0;
    empty.textContent = t(catalog.ready ? 'calculator-empty' : catalog.loadFailed ? 'calculator-load-error' : 'calculator-loading');
    list.replaceChildren(rows);
    updateCalculatorTotal();
}

function updateCalculatorTotal() {
    const catalog = calculatorCatalog;
    const order = [];
    let total = 0;
    let valid = true;
    document.querySelectorAll('#calculator-items [data-item-id]').forEach(row => {
        const id = row.dataset.itemId;
        const item = catalog.items[id];
        const quantity = row.querySelector('[data-item-quantity]');
        const amount = parseCalculatorDecimal(quantity.value, 3, 99999999);
        const invalid = Number.isNaN(amount);
        quantity.setCustomValidity(invalid ? t('calculator-invalid-quantity') : '');
        quantity.setAttribute('aria-invalid', String(invalid));
        const lineTotal = Math.round(item.priceHalalas * (amount || 0) / 1000);
        row.querySelector('[data-item-total]').textContent = invalid ? '—' : calculatorCurrency(lineTotal);

        valid = valid && !invalid;
        total += lineTotal;
        if (amount > 0) order.push({ item, amount, lineTotal });
    });
    document.getElementById('calculator-total').textContent = valid ? calculatorCurrency(total) : '—';
    document.getElementById('calculator-copy').disabled = !valid || order.length === 0;
    document.getElementById('calculator-copy-text').hidden = true;
    document.getElementById('calculator-copy-status').textContent = '';
    return { valid, total, order };
}

function resetCalculatorForm() {
    const form = document.getElementById('calculator-item-form');
    form.reset();
    delete form.dataset.itemId;
    document.getElementById('calculator-cancel-edit').hidden = true;
    document.getElementById('calculator-status').textContent = '';
}

function editCalculatorItem(id) {
    if (calculatorCatalog.saving) return;
    const item = calculatorCatalog.items[id];
    const form = document.getElementById('calculator-item-form');
    resetCalculatorForm();
    form.dataset.itemId = id;
    form.elements.itemName.value = item.name;
    form.elements.unit.value = item.unit;
    form.elements.price.value = (item.priceHalalas / 100).toFixed(2);
    document.getElementById('calculator-cancel-edit').hidden = false;
    form.elements.itemName.focus();
}

async function saveCalculatorItem(event) {
    event.preventDefault();
    const catalog = calculatorCatalog;
    if (!catalog?.ready || catalog.saving || catalog.companyId !== currentCompany || !document.body.classList.contains('role-admin')) return;
    const form = event.currentTarget;
    const status = document.getElementById('calculator-status');
    const name = form.elements.itemName.value.trim();
    const unit = form.elements.unit.value.trim();
    const priceHalalas = parseCalculatorDecimal(form.elements.price.value, 2, 99999999);
    if (!name || !unit || !Number.isFinite(priceHalalas)) {
        status.textContent = t('calculator-invalid-item');
        return;
    }

    const id = form.dataset.itemId;
    if (id && !catalog.items[id]) {
        resetCalculatorForm();
        status.textContent = t('calculator-unavailable-item');
        return;
    }
    const ref = id ? catalog.ref.child(id) : catalog.ref.push();
    const submit = form.querySelector('button[type="submit"]');
    catalog.saving = true;
    submit.disabled = true;
    try {
        if (id) {
            const result = await ref.transaction(existing => existing ? { name, unit, priceHalalas } : undefined);
            if (!result.committed) {
                if (calculatorCatalog === catalog) {
                    resetCalculatorForm();
                    status.textContent = t('calculator-unavailable-item');
                }
                return;
            }
        } else {
            await ref.set({ name, unit, priceHalalas });
        }
        if (calculatorCatalog === catalog) {
            resetCalculatorForm();
            status.textContent = t('calculator-saved');
        }
    } catch (err) {
        if (calculatorCatalog === catalog) status.textContent = t('calculator-save-error');
    } finally {
        catalog.saving = false;
        if (calculatorCatalog === catalog) submit.disabled = !catalog.ready;
    }
}

async function deleteCalculatorItem(id) {
    const catalog = calculatorCatalog;
    if (!catalog?.ready || catalog.saving || catalog.companyId !== currentCompany || !document.body.classList.contains('role-admin')) return;
    const item = catalog.items[id];
    if (!item || !confirm(`${t('calculator-confirm-delete')} ${item.name}?`)) return;
    try {
        await catalog.ref.child(id).remove();
        catalog.quantities.delete(id);
        if (calculatorCatalog === catalog && document.getElementById('calculator-item-form').dataset.itemId === id) resetCalculatorForm();
    } catch (err) {
        if (calculatorCatalog === catalog) document.getElementById('calculator-status').textContent = t('calculator-save-error');
    }
}

function clearCalculatorQuantities() {
    if (!calculatorCatalog) return;
    calculatorCatalog.quantities.clear();
    document.querySelectorAll('#calculator-items [data-item-quantity]').forEach(input => { input.value = ''; });
    updateCalculatorTotal();
}

async function copyCalculatorOrder() {
    const catalog = calculatorCatalog;
    if (!catalog) return;
    const { valid, total, order } = updateCalculatorTotal();
    if (!valid || !order.length) return;
    const quantity = new Intl.NumberFormat(currentAppLang, { maximumFractionDigits: 3 });
    const lines = order.map(({ item, amount, lineTotal }) => `${item.name} (${item.unit}) × ${quantity.format(amount / 1000)} = ${calculatorCurrency(lineTotal)}`);
    const text = `${lines.join('\n')}\n${t('calculator-total')} ${calculatorCurrency(total)}`;
    const status = document.getElementById('calculator-copy-status');
    try {
        await navigator.clipboard.writeText(text);
        if (calculatorCatalog === catalog) status.textContent = t('calculator-copied');
    } catch (err) {
        if (calculatorCatalog !== catalog) return;
        const copyField = document.getElementById('calculator-copy-text');
        copyField.value = text;
        copyField.hidden = false;
        copyField.focus();
        copyField.select();
        status.textContent = t('calculator-copy-manual');
    }
}
