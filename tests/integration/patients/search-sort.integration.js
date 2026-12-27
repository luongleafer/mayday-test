const crypto = require('node:crypto');
const request = require('supertest');
const { loadIntegrationConfig } = require('../support/config');
const { requireAdapterMethods } = require('../support/adapter-validation');

const config = loadIntegrationConfig();
const adapter = require(config.adapterPath);
const endpoint = '/api/v1/doctor/patients';
const runId = crypto.randomBytes(5).toString('hex');
const tag = `qa9p${runId}`; // An alphanumeric token cannot fuzzy-match another run's tag.
const ownedPhones = new Set();
const fixtures = [];
const collator = new Intl.Collator('vi');
let verifiedDatabase = false;
let roles;
let actors;

function api(method, path, { body, query, token } = {}) {
    let call = request(config.baseUrl)[method](path).timeout({ response: 10000, deadline: 15000 });
    if (token) call = call.set('Authorization', `Bearer ${token}`);
    if (query) call = call.query(query);
    if (body !== undefined) call = call.send(body);
    return call;
}

function expectOk(response) {
    expect(response.status).toBe(200);
    expect(String(response.body?.code)).toBe('1000');
    return response.body;
}

async function adapterCall(method, values = {}) {
    return adapter[method]({ ...values, expectedDatabaseName: config.databaseName });
}

function newPhone() {
    return `09${crypto.randomInt(10000000, 100000000)}`;
}

async function actor(role) {
    const account = { full_name: `QA_SEARCHSORT_ACTOR_${runId}_${role}`, phone: newPhone(),
        password: `Mayday-${crypto.randomBytes(12).toString('hex')}` };
    ownedPhones.add(account.phone);
    const signup = expectOk(await api('post', '/api/auth/signup', { body: account }));
    expect(Number(signup.data?.user_id)).toBeGreaterThan(0);
    if (role !== 'patient') {
        const promotion = await adapterCall('promoteUser', { phone: account.phone, roleId: roles[role] });
        expect(Number(promotion?.roleId)).toBe(roles[role]);
    }
    const login = expectOk(await api('post', '/api/auth/login', {
        body: { phone: account.phone, password: account.password }
    }));
    expect(login.data?.token).toEqual(expect.any(String));
    expect(login.data.token.length).toBeGreaterThan(0);
    return login.data.token;
}

async function search(query = {}, token = actors.doctor) {
    const body = expectOk(await api('get', endpoint, { query, token }));
    expect(Array.isArray(body.data)).toBe(true);
    expect(Number.isSafeInteger(Number(body.total_records))).toBe(true);
    expect(Number(body.total_records)).toBeGreaterThanOrEqual(0);
    return { items: body.data, total: Number(body.total_records) };
}

function ids(items) { return items.map(item => Number(item.user_id)); }

function sorted(items, field, direction) {
    const sign = direction === 'desc' ? -1 : 1;
    return [...items].sort((a, b) => sign * collator.compare(a[field], b[field]) || Number(a.user_id) - Number(b.user_id));
}

async function allPages(query = {}, pageSize = 4) {
    const first = await search({ ...query, page: 1, limit: pageSize });
    if (first.total > 200) throw new Error('Use a small isolated test database (at most 200 patients) for this suite.');
    const items = [...first.items];
    for (let page = 2; page <= Math.ceil(first.total / pageSize); page++) {
        const next = await search({ ...query, page, limit: pageSize });
        expect(next.total).toBe(first.total);
        items.push(...next.items);
    }
    expect(items).toHaveLength(first.total);
    expect(new Set(ids(items)).size).toBe(first.total);
    return items;
}

beforeAll(async () => {
    requireAdapterMethods(adapter, ['assertTestDatabase', 'getRoleIds', 'promoteUser', 'deleteUser']);
    const database = await adapterCall('assertTestDatabase');
    if (database?.isTestDatabase !== true || database.databaseName !== config.databaseName) {
        throw new Error('Adapter did not confirm the isolated database; no HTTP requests were sent.');
    }
    verifiedDatabase = true;
    roles = await adapterCall('getRoleIds');
    for (const role of ['admin', 'doctor', 'patient', 'nurse']) {
        if (!Number.isInteger(roles?.[role]) || roles[role] <= 0) throw new Error(`Missing ${role} role ID.`);
    }
    actors = {};
    for (const role of ['admin', 'doctor', 'patient', 'nurse']) actors[role] = await actor(role);

    let prefix;
    for (let attempt = 0; attempt < 10; attempt++) {
        prefix = `09${crypto.randomInt(100000, 1000000)}`;
        if ((await search({ keyword: prefix })).total === 0) break;
        prefix = undefined;
    }
    if (!prefix) throw new Error('Could not reserve an unused phone prefix for fixtures.');

    const definitions = [
        ['Nguyễn Văn An', 'Nam', 1980], ['Đỗ Bình', 'Nu', 1995], ['Nguyễn Văn Bình', 'Nam', 1990],
        ...Array.from({ length: 10 }, (_, i) => [`Staff ${String(i + 1).padStart(2, '0')}`, i % 2 ? 'Nu' : 'Nam', 1985 + i]),
        ['An Bình', 'Nu', 1999], ['An Bình', 'Nam', 1999]
    ];
    for (const [index, [name, gender, year]] of definitions.entries()) {
        const patient = { full_name: `${tag} ${name}`, phone: `${prefix}${String(30 - index).padStart(2, '0')}`,
            gender, date_of_birth: `${year}-06-15`, password: `Fixture-${crypto.randomBytes(12).toString('hex')}` };
        ownedPhones.add(patient.phone); // Track before sending, including partial/failed creation.
        const created = expectOk(await api('post', endpoint, { body: patient, token: actors.doctor }));
        expect(Number(created.data?.user_id)).toBeGreaterThan(0);
        fixtures.push({ user_id: Number(created.data.user_id), full_name: patient.full_name,
            phone: patient.phone, gender, year_of_birth: year });
    }
    const check = await search({ keyword: tag, limit: 20 });
    expect(check.total).toBe(15);
    expect(ids(check.items)).toEqual(ids(fixtures));
});

afterAll(async () => {
    if (!verifiedDatabase) return;
    const errors = [];
    for (const phone of ownedPhones) {
        try {
            await adapterCall('deleteUser', { phone });
            ownedPhones.delete(phone);
        } catch (error) { errors.push(`${phone}: ${error.message}`); }
    }
    if (errors.length) throw new Error(`Exact fixture cleanup failed: ${errors.join('; ')}`);
});

describe(`Target ${config.targetName} - Patient search and sort`, () => {
    test('W2-PSORT-01 - doctor receives the patient schema and filtered total', async () => {
        const result = await search({ keyword: tag, limit: 20 });
        expect(result.total).toBe(15);
        expect(result.items).toEqual(fixtures);
    });

    test.each([
        ['02', () => `${tag} NGUYEN VAN AN`, 0],
        ['03', () => `${tag} do binh`, 1],
        ['04', () => `${tag} Nguyễn Văn An`.normalize('NFD'), 0],
        ['05', () => `${tag} nguyne van an`, 0]
    ])('W2-PSORT-%s - Vietnamese accent/case/Unicode/typo search ranks the best name', async (_id, keyword, index) => {
        const result = await search({ keyword: keyword(), limit: 20 });
        expect(Number(result.items[0]?.user_id)).toBe(fixtures[index].user_id);
        expect(result.items[0].full_name).toBe(fixtures[index].full_name);
    });

    test('W2-PSORT-06 - full phone number returns only its patient', async () => {
        const result = await search({ keyword: fixtures[0].phone });
        expect(result.total).toBe(1);
        expect(ids(result.items)).toEqual([fixtures[0].user_id]);
    });

    test('W2-PSORT-07 - formatted phone number matches stored digits', async () => {
        const phone = fixtures[0].phone.replace(/(\d{4})(\d{3})(\d{3})/, '$1 $2 $3');
        const result = await search({ keyword: phone });
        expect(result.total).toBe(1);
        expect(ids(result.items)).toEqual([fixtures[0].user_id]);
    });

    test('W2-PSORT-08 - partial phone prefix matches all owned patients', async () => {
        const result = await search({ keyword: fixtures[0].phone.slice(0, 8), limit: 20 });
        expect(result.total).toBe(15);
        expect(ids(result.items)).toEqual(ids(fixtures));
    });

    test('W2-PSORT-09 - unmatched keyword returns an empty list and zero total', async () => {
        const result = await search({ keyword: `zz9${crypto.randomBytes(12).toString('hex')}` });
        expect(result).toEqual({ items: [], total: 0 });
    });

    test('W2-PSORT-10 - punctuation-only search returns no matches', async () => {
        expect(await search({ keyword: '---' })).toEqual({ items: [], total: 0 });
    });

    test('W2-PSORT-11 - blank keyword behaves like an omitted keyword', async () => {
        expect(await search({ keyword: '   ', limit: 7 })).toEqual(await search({ limit: 7 }));
    });

    test('W2-PSORT-12 - default directory order uses ascending patient IDs', async () => {
        const items = await allPages();
        expect(ids(items)).toEqual([...ids(items)].sort((a, b) => a - b));
    });

    test('W2-PSORT-13 - relevance is applied before limiting the first search page', async () => {
        const first = await search({ keyword: fixtures[1].full_name, limit: 1 });
        expect(first.items).toHaveLength(1);
        expect(Number(first.items[0].user_id)).toBe(fixtures[1].user_id);
        expect(first.total).toBeGreaterThan(1);
    });

    const orders = [['full_name', 'asc'], ['full_name', 'desc'], ['phone', 'asc'], ['phone', 'desc']];
    test.each(orders.map(([field, dir], i) => [String(14 + i), field, dir]))(
        'W2-PSORT-%s - explicit %s/%s sort with a keyword overrides relevance', async (_id, field, dir) => {
            const items = await allPages({ keyword: tag, sort_by: field, sort_dir: dir });
            expect(ids(items)).toEqual(ids(sorted(fixtures, field, dir)));
        }
    );

    test.each(orders.map(([field, dir], i) => [String(18 + i), field, dir]))(
        'W2-PSORT-%s - explicit %s/%s sort without a keyword is global and consistent', async (_id, field, dir) => {
            const items = await allPages({ sort_by: field, sort_dir: dir });
            expect(ids(items)).toEqual(ids(sorted(items, field, dir)));
            const own = items.filter(item => item.full_name.startsWith(`${tag} `));
            expect(ids(own)).toEqual(ids(sorted(fixtures, field, dir)));
        }
    );

    test('W2-PSORT-22 - name pagination has no duplicate or omitted patients', async () => {
        const items = await allPages({ keyword: tag, sort_by: 'full_name', sort_dir: 'asc' }, 4);
        expect(ids(items)).toEqual(ids(sorted(fixtures, 'full_name', 'asc')));
    });

    test('W2-PSORT-23 - second page retains the global descending phone order', async () => {
        const result = await search({ keyword: tag, sort_by: 'phone', sort_dir: 'desc', page: 2, limit: 4 });
        expect(result.total).toBe(15);
        expect(ids(result.items)).toEqual(ids(sorted(fixtures, 'phone', 'desc').slice(4, 8)));
    });

    test('W2-PSORT-24 - out-of-range page is empty but retains the filtered total', async () => {
        expect(await search({ keyword: tag, page: 100, limit: 4 })).toEqual({ items: [], total: 15 });
    });

    test.each([
        ['25', { gender: 'Nam' }, item => item.gender === 'Nam'],
        ['26', { min_year: 1989, max_year: 1995 }, item => item.year_of_birth >= 1989 && item.year_of_birth <= 1995],
        ['27', { min_year: 1995 }, item => item.year_of_birth === 1995],
        ['28', { max_year: 1980 }, item => item.year_of_birth === 1980],
        ['29', { gender: 'Nu', min_year: 1995, max_year: 1995 }, item => item.gender === 'Nu' && item.year_of_birth === 1995]
    ])('W2-PSORT-%s - search, demographic filters and sorting combine', async (_id, filters, predicate) => {
        const expected = sorted(fixtures.filter(predicate), 'phone', 'desc');
        const result = await search({ keyword: tag, ...filters, sort_by: 'phone', sort_dir: 'desc', limit: 20 });
        expect(result.total).toBe(expected.length);
        expect(ids(result.items)).toEqual(ids(expected));
    });

    test.each([['30', { sort_by: 'year_of_birth' }], ['31', { sort_by: 'phone', sort_dir: 'sideways' }]])(
        'W2-PSORT-%s - invalid sort fields/directions are rejected', async (_id, sort) => {
            const response = await api('get', endpoint, { query: { keyword: tag, ...sort }, token: actors.doctor });
            expect(response.status).toBe(400);
            expect(String(response.body.code)).toBe('1004');
        }
    );

    test('W2-PSORT-32 - missing authentication is rejected', async () => {
        const response = await api('get', endpoint);
        expect(response.status).toBe(401);
        expect(String(response.body.code)).toBe('9998');
    });

    test.each([['33', 'patient'], ['34', 'nurse']])('W2-PSORT-%s - %s cannot query the patient directory', async (_id, role) => {
        const response = await api('get', endpoint, { query: { keyword: tag }, token: actors[role] });
        expect(response.status).toBe(403);
        expect(String(response.body.code)).toBe('1009');
    });

    test('W2-PSORT-35 - admin can search and sort all owned patients', async () => {
        const result = await search({ keyword: tag, sort_by: 'phone', sort_dir: 'asc', limit: 20 }, actors.admin);
        expect(ids(result.items)).toEqual(ids(sorted(fixtures, 'phone', 'asc')));
    });

    test('W2-PSORT-36 - malformed bearer token returns the shared authentication error envelope', async () => {
        const response = await api('get', endpoint, { token: 'not-a-jwt' });
        expect(response.status).toBe(401);
        expect(String(response.body.code)).toBe('9998');
    });
});
