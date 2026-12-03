import { spawn } from 'node:child_process'
import { access, copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { createConnection } from 'node:net'
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'

const root = fileURLToPath(new URL('../', import.meta.url))
const workspace = join(root, '.local-renewal')
const [command, trainerArgument = '../vitalify-trainner-app'] = process.argv.slice(2)
const trainerRepo = resolve(root, trainerArgument)
const adminStack = { name: 'admin', port: 45121, appPort: 3010 }
const trainerStack = { name: 'trainer', port: 46121, appPort: 8089 }
const stacks = [adminStack, trainerStack]
const fixturePassword = 'Local-Renovacion-2026!'
const gymEmail = 'gimnasio@vitalify.test'
const cashierEmail = 'caja@vitalify.test'
const members = [
  { id: 101, email: 'socio.app@vitalify.test', name: 'Sofía', lastName: 'Prueba' },
  { id: 102, email: 'socio.gym@vitalify.test', name: 'Mateo', lastName: 'Prueba' },
]

function run(binary, args, { cwd = root, env = process.env, capture = false } = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(binary, args, { cwd, env, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' })
    let output = ''
    let errors = ''
    child.stdout?.on('data', data => { output += data })
    child.stderr?.on('data', data => { errors += data })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (code === 0 || signal === 'SIGINT') resolveRun(output)
      else reject(new Error(`${binary} ${args.at(-1)} terminó con ${code ?? signal}\n${errors.trim()}\n${output.trim()}`.trim()))
    })
  })
}

function cli(stack, args, capture = false) {
  const cwd = join(workspace, stack.name)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(SUPABASE_|POSTGRES_|PG[A-Z])/.test(key)))
  return run('bun', ['x', 'supabase', '--workdir', cwd, ...args], { cwd, env, capture })
}

function config({ name, port, appPort }) {
  return `project_id = "vitalify-renewal-local-${name}"
[api]
port = ${port}
[db]
port = ${port + 1}
shadow_port = ${port - 1}
major_version = 17
[db.pooler]
enabled = false
port = ${port + 8}
[db.seed]
enabled = false
[studio]
enabled = false
port = ${port + 2}
[local_smtp]
enabled = false
port = ${port + 3}
[analytics]
enabled = false
port = ${port + 6}
[realtime]
enabled = false
[storage]
enabled = false
[auth]
site_url = "http://127.0.0.1:${appPort}"
enable_signup = false
[edge_runtime]
enabled = ${name === 'trainer'}
inspector_port = 9083
${name === 'trainer' ? '[functions.gym-renewal]\nverify_jwt = false\n' : ''}`
}

async function prepare() {
  const trainerSupabase = join(trainerRepo, 'supabase')
  const migrations = {
    admin: (await readdir(join(root, 'supabase', 'migrations'))).filter(file => /^\d+_.+\.sql$/.test(file)),
    trainer: [
      '20260527020000_create_client_membership.sql',
      '20261001120000_effective_access_for.sql',
      '20261002180000_fix_trainer_source_cast.sql',
      '20261202201028_gym_renewal_codes.sql',
    ],
  }
  const functionPath = join(trainerSupabase, 'functions', 'gym-renewal', 'index.ts')
  const functionSource = await readFile(functionPath)
  await mkdir(workspace, { recursive: true })
  const secretsPath = join(workspace, 'secrets.json')
  try {
    await writeFile(secretsPath, JSON.stringify({ integration: randomBytes(32).toString('hex'), renewal: randomBytes(32).toString('hex') }), { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const secrets = JSON.parse(await readFile(secretsPath, 'utf8'))

  for (const stack of stacks) {
    const directory = join(workspace, stack.name, 'supabase')
    const migrationDir = join(directory, 'migrations')
    await mkdir(migrationDir, { recursive: true })
    await writeFile(join(directory, 'config.toml'), config(stack))
    await copyFile(join(root, 'scripts', 'local-renewal', `${stack.name}.sql`), join(migrationDir, '20260101000000_local_baseline.sql'))
    for (const file of migrations[stack.name]) {
      const source = stack === adminStack ? join(root, 'supabase') : trainerSupabase
      await copyFile(join(source, 'migrations', file), join(migrationDir, file))
    }
  }

  const entry = join(workspace, trainerStack.name, 'supabase', 'functions', 'gym-renewal', 'index.ts')
  await mkdir(dirname(entry), { recursive: true })
  await writeFile(entry, functionSource)
  await writeFile(join(dirname(dirname(entry)), '.env'), `VITALIFY_INTEGRATION_SECRET=${secrets.integration}\nVITALIFY_RENEWAL_CODE_SECRET=${secrets.renewal}\n`)
}

async function connection(stack) {
  const output = await cli(stack, ['status', '-o', 'env'], true)
  const vars = Object.fromEntries([...output.matchAll(/^([A-Z_]+)="?([^"\r\n]+)"?\r?$/gm)].map(match => [match[1], match[2]]))
  const url = new URL(vars.API_URL)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.port !== String(stack.port)) {
    throw new Error(`La API de ${stack.name} no apunta al puerto local esperado`)
  }
  if (!vars.ANON_KEY || !vars.SERVICE_ROLE_KEY) throw new Error(`Faltan las claves locales de ${stack.name} en supabase status`)
  return { url: url.origin, anon: vars.ANON_KEY, service: vars.SERVICE_ROLE_KEY }
}

function client(connection, service = true) {
  return createClient(connection.url, service ? connection.service : connection.anon, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

async function authUser(db, email, roles = []) {
  const { data, error } = await db.auth.admin.listUsers()
  if (error) throw error
  const existing = data.users.find(user => user.email === email)
  if (existing) return existing.id
  const result = await db.auth.admin.createUser({ email, password: fixturePassword, email_confirm: true, app_metadata: { roles } })
  if (result.error) throw result.error
  return result.data.user.id
}

async function seedRows(db, table, rows) {
  const { error } = await db.from(table).upsert(rows, { ignoreDuplicates: true })
  if (error) throw new Error(`${table}: ${error.message}`)
}

async function seed(admin, trainer) {
  const cashier = await authUser(admin, cashierEmail)
  const gym = await authUser(trainer, gymEmail, ['TRAINER'])
  const accounts = await Promise.all(members.map(async member => ({ ...member, auth: await authUser(trainer, member.email, ['USER']) })))
  const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
  const expired = daysAgo(7)

  await seedRows(trainer, 'User', [
    { id: 100, email: gymEmail, role: 'TRAINER', authProviderId: gym, isGym: true },
    ...accounts.map(member => ({ id: member.id, email: member.email, role: 'USER', authProviderId: member.auth, isGym: false })),
  ])
  await seedRows(trainer, 'UserProfile', accounts.map(member => ({ userId: member.id, firstName: member.name, lastName: member.lastName })))
  await seedRows(trainer, 'TrainerClient', accounts.map(member => ({ id: member.id, trainerId: 100, clientId: member.id })))
  await seedRows(trainer, 'Membership', accounts.map(member => ({ id: member.id, userId: member.id, status: 'EXPIRED', endDate: expired })))

  await seedRows(admin, 'companies', { id: 1, name: 'Gimnasio local', vitalify_id: 100, vitalify_email: gymEmail })
  await seedRows(admin, 'locations', { id: 1, name: 'Sucursal local', city: 'Hermosillo', company_id: 1 })
  await seedRows(admin, 'user_access', { id: 1, user_id: cashier, company_id: 1, location_id: 1, role: 'worker' })
  await seedRows(admin, 'shifts', { id: 1, opened_by: cashier, location_id: 1 })
  await seedRows(admin, 'plans', { id: 1, company_id: 1, name: 'Mensual local', price: 450, duration: '1 month' })
  await seedRows(admin, 'clients', accounts.map(member => ({
    id: member.id, company_id: 1, name: member.name, last_name: member.lastName, email: member.email,
    vitalify_client_id: member.id, vitalify_app_paid_until: expired, vitalify_billing_synced_at: expired,
  })))
  await seedRows(admin, 'subscriptions', accounts.map(member => ({
    id: member.id, client_id: member.id, plan_id: 1, location_id: 1, start_date: daysAgo(37), end_date: expired,
  })))
}

async function start() {
  await prepare()
  for (const stack of stacks) {
    console.log(`Arrancando Supabase local de ${stack.name} (${stack.port})…`)
    await cli(stack, ['start'], true)
    await cli(stack, ['migration', 'up'])
  }
  await seedLocalStacks()
}

async function seedLocalStacks() {
  const [admin, trainer] = await Promise.all(stacks.map(connection))
  await seed(client(admin), client(trainer))
  console.log(`Cuentas ficticias listas. Contraseña local: ${fixturePassword}`)
  console.log(`Caja: ${cashierEmail}. Socios: ${members.map(member => member.email).join(', ')}.`)
}

async function launch(app) {
  const stack = app === 'admin' ? adminStack : trainerStack
  const occupied = await new Promise((resolvePort, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: stack.appPort })
    socket.once('connect', () => { socket.end(); resolvePort(true) })
    socket.once('error', error => {
      if (error.code === 'ECONNREFUSED') resolvePort(false)
      else reject(error)
    })
  })
  if (occupied) {
    const service = app === 'admin' ? 'Caja' : 'Metro de Trainer'
    throw new Error(`${service}: el puerto ${stack.appPort} ya está en uso. Si el entorno local ya está abierto, úsalo en http://127.0.0.1:${stack.appPort}. Para reiniciarlo, cierra primero la terminal que lo inició.`)
  }

  const [admin, trainer] = await Promise.all(stacks.map(connection))
  const secrets = JSON.parse(await readFile(join(workspace, 'secrets.json'), 'utf8'))
  if (app === 'admin') {
    await run(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '3010'], {
      env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: admin.url, NEXT_PUBLIC_SUPABASE_ANON_KEY: admin.anon,
        SUPABASE_SERVICE_ROLE_KEY: admin.service, TRAINER_APP_SUPABASE_URL: trainer.url, TRAINER_APP_SUPABASE_ANON_KEY: trainer.anon,
        VITALIFY_INTEGRATION_SECRET: secrets.integration },
    })
  } else {
    const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
    const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
    await access(adb)
    const devices = await run(adb, ['devices'], { capture: true })
    const emulators = [...devices.matchAll(/^(emulator-\d+)\s+device\s*$/gm)].map(match => match[1])
    const emulator = process.env.ANDROID_SERIAL ?? (emulators.length === 1 ? emulators[0] : null)
    if (!emulators.includes(emulator)) throw new Error('Abre un emulador Android. Si hay varios, indica cuál con ANDROID_SERIAL.')
    const installed = await run(adb, ['-s', emulator, 'shell', 'pm', 'list', 'packages', 'com.velarizon.vitalify'], { capture: true })
    if (!installed.includes('package:com.velarizon.vitalify')) throw new Error('Falta instalar el development build de Trainer en el emulador.')
    for (const port of [trainerStack.port, trainerStack.appPort]) {
      await run(adb, ['-s', emulator, 'reverse', `tcp:${port}`, `tcp:${port}`])
    }
    await run(process.execPath, ['--dns-result-order=ipv4first', 'node_modules/expo/bin/cli', 'start', '--dev-client', '--android', '--localhost', '--port', '8089'], {
      cwd: trainerRepo,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('EXPO_PUBLIC_'))),
        ANDROID_HOME: sdk, ANDROID_SERIAL: emulator, EXPO_NO_DOTENV: '1',
        EXPO_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${trainerStack.port}`, EXPO_PUBLIC_SUPABASE_KEY: trainer.anon },
    })
  }
}

async function smoke() {
  const [admin, trainer] = await Promise.all(stacks.map(connection))
  const cookies = new Map()
  const cashier = createServerClient(admin.url, admin.anon, {
    cookies: {
      getAll: () => Array.from(cookies.values()),
      setAll: values => { for (const cookie of values) cookies.set(cookie.name, cookie) },
    },
  })
  const login = await cashier.auth.signInWithPassword({ email: cashierEmail, password: fixturePassword })
  if (login.error) throw login.error

  async function checkoutRequest(data) {
    const response = await fetch(`http://127.0.0.1:${adminStack.appPort}/api/vitalify/renewal`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', Cookie: Array.from(cookies.values(), c => `${c.name}=${encodeURIComponent(c.value)}`).join('; ') },
      body: JSON.stringify(data),
    })
    const details = await response.text()
    if (!response.ok) throw new Error(`Caja respondió ${response.status}: ${details.slice(0, 300)}`)
    return JSON.parse(details)
  }

  async function memberSession(email) {
    const member = client(trainer, false)
    const { error } = await member.auth.signInWithPassword({ email, password: fixturePassword })
    if (error) throw error
    return member
  }

  async function rpc(db, method, args) {
    const { data, error } = await db.rpc(method, args)
    if (error) throw error
    return data
  }

  const accounts = await Promise.all(members.map(member => memberSession(member.email)))
  const ledger = client(admin)
  for (const member of members) {
    const { count, error } = await ledger.from('payments').select('id', { head: true, count: 'exact' }).eq('subscription_id', member.id)
    if (error) throw error
    assert.equal(count, 0, 'Las cuentas ya tienen pagos de prueba. Ejecuta reset para repetir smoke.')
  }
  for (let index = 0; index < members.length; index += 1) {
    const selection = { clientId: members[index].id, locationId: 1, ...(index === 1 ? { planId: 1 } : {}) }
    const quote = await checkoutRequest({ action: 'quote', ...selection })
    assert.equal(quote.status, 'linked')
    assert.equal(quote.amount, index === 0 ? 99 : 549)

    const request = { action: 'checkout', ...selection, orderId: crypto.randomUUID(), amount: quote.amount,
      paidUntil: quote.paidUntil, paymentMethod: 'cash' }
    const receipt = await checkoutRequest(request)
    assert.equal(receipt.status, 'issued', 'La orden se guardó pero no se emitió el código')
    assert.ok(receipt.code)
    assert.deepEqual(await checkoutRequest(request), receipt)
    assert.deepEqual(await checkoutRequest({ action: 'latest', ...selection }), receipt)

    const wrongAccount = await rpc(accounts[1 - index], 'redeem_gym_renewal', { p_code: receipt.code })
    assert.equal(wrongAccount.error, 'INVALID_CODE')
    const account = accounts[index]
    const redeemed = await rpc(account, 'redeem_gym_renewal', { p_code: receipt.code })
    assert.equal(new Date(redeemed.paidUntil).toLocaleDateString('sv-SE', { timeZone: 'America/Hermosillo' }), quote.paidUntil)
    assert.equal((await rpc(account, 'redeem_gym_renewal', { p_code: receipt.code })).error, 'CODE_USED')
    const access = await rpc(account, 'get_effective_access')
    assert.equal(access.hasAccess, true)
    assert.equal(access.expiresAt, redeemed.paidUntil)
    assert.equal(access.expiresOn, quote.paidUntil)

    const { data: payments, error } = await ledger.from('payments').select('id,amount').eq('subscription_id', selection.clientId)
    if (error) throw error
    assert.deepEqual(payments, [{ id: receipt.paymentId, amount: quote.amount }])
    console.log(`${index === 0 ? 'Solo Vitalify' : 'Gimnasio + Vitalify'}: un pago, un canje y vigencia ${quote.paidUntil}.`)
  }
}

try {
  switch (command) {
    case 'prepare': await prepare(); break
    case 'start': await start(); break
    case 'admin': case 'trainer': await launch(command); break
    case 'smoke': await smoke(); break
    case 'reset':
      await prepare()
      for (const stack of stacks) { await connection(stack); await cli(stack, ['db', 'reset']) }
      await seedLocalStacks()
      break
    case 'stop': for (const stack of stacks) await cli(stack, ['stop']); break
    default: throw new Error('Uso: node scripts/local-renewal.mjs <prepare|start|admin|trainer|smoke|reset|stop> [ruta-trainer]')
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
