// End-to-end checks: the real module instance against a fake Syncthing, through Companion's
// instance contract. This is the level at which "it connects" can actually be verified.
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
const D = '../dist'
const ModuleInstance = (await import(`${D}/main.js`)).default

let failures = 0
const check = (name, cond, detail = '') => {
	if (cond) console.log(`  PASS  ${name}`)
	else {
		failures++
		console.log(`  FAIL  ${name} ${detail}`)
	}
}

const waitFor = async (predicate, what, timeoutMs = 8000) => {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (predicate()) return true
		await new Promise((r) => setTimeout(r, 25))
	}
	console.log(`  (timed out waiting for ${what})`)
	return false
}

/** A stand-in for what Companion hands a module instance. */
function makeContext() {
	const record = {
		statuses: [],
		logs: [],
		variables: {},
		savedConfig: undefined,
		savedSecrets: undefined,
		saveCount: 0,
		presets: {},
		actions: {},
		feedbacks: {},
	}

	const context = {
		_isInstanceContext: true,
		id: 'test-instance',
		label: 'Syncthing test',
		upgradeScripts: [],
		saveConfig: (config, secrets) => {
			record.saveCount++
			record.savedConfig = config
			record.savedSecrets = secrets
		},
		updateStatus: (status, message) => record.statuses.push({ status, message }),
		oscSend: () => {},
		recordAction: () => {},
		setActionDefinitions: (actions) => {
			record.actions = actions
		},
		subscribeActions: () => {},
		unsubscribeActions: () => {},
		setFeedbackDefinitions: (feedbacks) => {
			record.feedbacks = feedbacks
		},
		unsubscribeFeedbacks: () => {},
		checkFeedbacks: () => {},
		checkAllFeedbacks: () => {},
		checkFeedbacksById: () => {},
		setPresetDefinitions: (structure, presets) => {
			record.presets = presets
		},
		setVariableDefinitions: () => {},
		setVariableValues: (values) => Object.assign(record.variables, values),
		getVariableValue: (id) => record.variables[id],
		// The discovery socket binds but never delivers anything, which keeps the network out of
		// this test while still exercising the code path that opens it.
		sharedUdpSocketHandlers: new Map(),
		sharedUdpSocketJoin: async () => 'fake-handle',
		sharedUdpSocketLeave: async () => {},
		sharedUdpSocketSend: async () => {},
	}

	return { context, record }
}

/** A fake Syncthing that answers everything the module asks for. */
async function startSyncthing({
	apiKey = 'the-real-key',
	requireKey = false,
	guiProtected = false,
	version = 'v1.29.2',
	folders = [{ id: 'show', label: 'Show' }],
	folderState = 'idle',
	statusDelay = 0,
} = {}) {
	const seen = []
	// How many folder status calls were open at the same time, at most.
	const load = { open: 0, peak: 0, total: 0 }

	const server = http.createServer((req, res) => {
		const url = new URL(req.url, 'http://localhost')
		seen.push({ path: url.pathname, key: req.headers['x-api-key'] })

		const send = (body) => {
			res.writeHead(200, { 'Content-Type': 'application/json' })
			res.end(JSON.stringify(body))
		}

		// The landing page, which is where the CSRF token comes from.
		if (url.pathname === '/') {
			if (guiProtected) {
				res.writeHead(401)
				res.end('Not Authorized')
				return
			}
			res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'CSRF-Token-ABCDE=tok; Path=/' })
			res.end('<html></html>')
			return
		}

		const hasKey = req.headers['x-api-key'] === apiKey
		const hasCsrf = req.headers['x-csrf-token-abcde'] === 'tok'

		if (url.pathname === '/rest/config') {
			if (!hasKey && !hasCsrf) {
				res.writeHead(403)
				res.end('CSRF Error')
				return
			}
			send({ gui: { apiKey } })
			return
		}

		if (requireKey && !hasKey) {
			res.writeHead(403)
			res.end('Forbidden')
			return
		}

		switch (url.pathname) {
			case '/rest/system/version':
				return send({ version, longVersion: `syncthing ${version}`, os: 'windows', arch: 'amd64' })
			case '/rest/system/status':
				return send({ myID: 'LOCAL1-AAAAAAA', uptime: 3661 })
			case '/rest/system/connections':
				return send({
					connections: {
						'REMOTE1-BBBBBBB': {
							connected: true,
							paused: false,
							address: '192.168.20.102:22000',
							clientVersion: 'v1.29.2',
						},
					},
					total: { inBytesTotal: 100, outBytesTotal: 200 },
				})
			case '/rest/system/error':
				return send({ errors: null })
			case '/rest/config/devices':
				return send([
					{ deviceID: 'LOCAL1-AAAAAAA', name: 'This PC', paused: false },
					{ deviceID: 'REMOTE1-BBBBBBB', name: 'Backup PC', paused: false },
				])
			case '/rest/config/folders':
				return send(folders.map((f) => ({ type: 'sendreceive', paused: false, devices: [], ...f })))
			case '/rest/config/restart-required':
				return send({ requiresRestart: false })
			case '/rest/db/status':
				load.open++
				load.total++
				load.peak = Math.max(load.peak, load.open)
				setTimeout(() => {
					load.open--
					send({
						state: folderState,
						globalBytes: 1000,
						localBytes: 1000,
						inSyncBytes: 1000,
						needBytes: 0,
						needTotalItems: 0,
						pullErrors: 0,
						receiveOnlyChangedFiles: 0,
					})
				}, statusDelay)
				return
			case '/rest/db/completion':
				return send({ completion: 100, globalBytes: 1000, needBytes: 0, needItems: 0, needDeletes: 0, sequence: 1 })
			case '/rest/events':
				// Answer the seed immediately, then hold the long poll open.
				if (url.searchParams.get('limit') === '1')
					return send([{ id: 5, globalID: 5, time: '', type: 'Starting', data: {} }])
				return
			default:
				res.writeHead(404)
				res.end('not found')
		}
	})

	await new Promise((r) => server.listen(0, '127.0.0.1', r))
	return { server, seen, load, port: server.address().port }
}

const baseConfig = (port) => ({
	host: '127.0.0.1',
	port,
	useHttps: false,
	ignoreCertErrors: true,
	autoApiKey: true,
	foundHosts: '',
})

console.log('1. connecting with a key that was typed in')
{
	const syncthing = await startSyncthing({ requireKey: true })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	await instance.init(baseConfig(syncthing.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => record.statuses.some((s) => s.status === 'ok'), 'the connection to come up')

	check('the status reaches ok', record.statuses.at(-1)?.status === 'ok', JSON.stringify(record.statuses))
	check('the version is published', record.variables.version === 'v1.29.2', String(record.variables.version))
	check('the uptime is formatted', record.variables.uptime === '01:01:01', String(record.variables.uptime))
	check('the remote device is counted', record.variables.devices_total === 1, String(record.variables.devices_total))
	check('the local device is not counted as remote', record.variables.device_name === 'This PC')
	check('the folder is counted', record.variables.folders_total === 1, String(record.variables.folders_total))
	check(
		'folder variables exist by id',
		record.variables.folder_show_state === 'idle',
		String(record.variables.folder_show_state),
	)
	check('everything reports in sync', record.variables.all_in_sync === 'true', String(record.variables.all_in_sync))
	check('nothing was saved back', record.saveCount === 0, String(record.saveCount))

	await instance.destroy()
	syncthing.server.close()
}

console.log('2. connecting after finding the key by itself')
{
	const syncthing = await startSyncthing({ requireKey: true, apiKey: 'found-key' })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	// The key field is left empty, which is what a fresh connection looks like.
	await instance.init(baseConfig(syncthing.port), true, { apiKey: '' })

	await waitFor(() => record.saveCount > 0, 'the key to be saved')
	check('the key is found and saved', record.savedSecrets?.apiKey === 'found-key', JSON.stringify(record.savedSecrets))

	// This is the regression: the key was found, saved, and then nothing happened.
	const cameUp = await waitFor(() => record.statuses.some((s) => s.status === 'ok'), 'the connection to come up')
	check('the connection comes up after the key is found', cameUp, JSON.stringify(record.statuses))
	check(
		'it does not sit at looking for the key',
		record.statuses.at(-1)?.status === 'ok',
		JSON.stringify(record.statuses.at(-1)),
	)
	check(
		'the found key is actually used',
		syncthing.seen.some((r) => r.path === '/rest/system/status' && r.key === 'found-key'),
	)
	check('the version is published', record.variables.version === 'v1.29.2', String(record.variables.version))

	await instance.destroy()
	syncthing.server.close()
}

console.log('3. a protected web interface stops at a clear message')
{
	const syncthing = await startSyncthing({ requireKey: true, guiProtected: true })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	await instance.init(baseConfig(syncthing.port), true, { apiKey: '' })
	await waitFor(
		() => record.statuses.some((s) => s.status === 'bad_config' && s.message !== 'No host chosen yet'),
		'the failure',
	)

	check('nothing is saved', record.saveCount === 0, String(record.saveCount))
	check(
		'the status says the key is missing',
		record.statuses.at(-1)?.message === 'No API key configured',
		JSON.stringify(record.statuses.at(-1)),
	)

	await instance.destroy()
	syncthing.server.close()
}

console.log('4. no host chosen means nothing is contacted')
{
	const syncthing = await startSyncthing()
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	await instance.init({ ...baseConfig(syncthing.port), host: '' }, true, { apiKey: '' })
	await new Promise((r) => setTimeout(r, 300))

	check('the status says so', record.statuses.at(-1)?.message === 'No host chosen yet', JSON.stringify(record.statuses))
	// The search checks this machine on its own, which is not the connection contacting anything.
	const asConnection = syncthing.seen.filter((r) => r.path !== '/rest/noauth/health')
	check('the connection contacted nothing', asConnection.length === 0, JSON.stringify(asConnection))
	check(
		'only the search looked',
		syncthing.seen.every((r) => r.path === '/rest/noauth/health'),
		JSON.stringify(syncthing.seen),
	)
	check('the connection variable is false', record.variables.connected === 'false')

	// The search does reach the instance on this machine, and finding it has to reach the open
	// configuration page, which only redraws when the configuration is saved.
	const found = await waitFor(() => record.saveCount > 0, 'the page to be redrawn')
	check('finding something redraws the configuration page', found, String(record.saveCount))
	check(
		'the saved configuration is unchanged',
		record.savedConfig?.host === '',
		JSON.stringify(record.savedConfig?.host),
	)
	check(
		'the found instance is published',
		record.variables.discovered_count === 1,
		String(record.variables.discovered_count),
	)

	const before = record.saveCount
	await new Promise((r) => setTimeout(r, 500))
	check('it is not redrawn again for the same list', record.saveCount === before, String(record.saveCount))

	await instance.destroy()
	syncthing.server.close()
}

console.log('5. picking a found instance fills in the host')
{
	const syncthing = await startSyncthing({ requireKey: true, apiKey: 'found-key' })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	await instance.init({ ...baseConfig(syncthing.port), host: '' }, true, { apiKey: '' })
	await new Promise((r) => setTimeout(r, 200))
	check('nothing is contacted while the host is empty', record.statuses.at(-1)?.message === 'No host chosen yet')

	// This is what selecting an entry in the found list sends back.
	await instance.configUpdated({ ...baseConfig(syncthing.port), host: '', foundHosts: '127.0.0.1' }, { apiKey: '' })

	check('the picked address becomes the host', instance.config.host === '127.0.0.1', instance.config.host)
	check('the picker resets itself', instance.config.foundHosts === '', JSON.stringify(instance.config.foundHosts))
	check('the choice is persisted', record.savedConfig?.host === '127.0.0.1', JSON.stringify(record.savedConfig?.host))

	const cameUp = await waitFor(() => record.statuses.some((s) => s.status === 'ok'), 'the connection to come up')
	check('it connects to the picked instance', cameUp, JSON.stringify(record.statuses.at(-1)))

	await instance.destroy()
	syncthing.server.close()
}

console.log('6. presets address variables through the connection label')
{
	const syncthing = await startSyncthing({ requireKey: true })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	await instance.init(baseConfig(syncthing.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => Object.keys(record.presets).some((id) => id.startsWith('folder_')), 'folder presets')

	const texts = () =>
		Object.values(record.presets)
			.map((p) => p.style?.text ?? '')
			.join(' | ')
	check('the label is used', texts().includes('$(Syncthing test:version)'), texts().slice(0, 200))
	check('folder presets use it too', texts().includes('$(Syncthing test:folder_show_completion)'))
	check(
		'no reference names the module id',
		!texts().includes('$(syncthing:') && !texts().includes('$(syncthingfoundation-syncthing:'),
	)

	// Companion sets a renamed label just before calling configUpdated.
	context.label = 'Media sync'
	await instance.configUpdated(baseConfig(syncthing.port), { apiKey: 'the-real-key' })
	check('a renamed connection gets new references', texts().includes('$(Media sync:version)'), texts().slice(0, 200))
	check('the old label is gone', !texts().includes('$(Syncthing test:'))

	await instance.destroy()
	syncthing.server.close()
}

console.log('7. actions and feedbacks offer the same folder and device fields')
{
	const syncthing = await startSyncthing({ requireKey: true })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	await instance.init(baseConfig(syncthing.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => Object.keys(record.feedbacks).length > 0 && Object.keys(record.actions).length > 0, 'definitions')

	const fields = (definitions, id) =>
		Object.entries(definitions).flatMap(([name, def]) =>
			(def?.options ?? []).filter((o) => o.id === id).map((o) => ({ name, option: o })),
		)
	const names = (list) => list.map((f) => f.name).join(', ')

	for (const id of ['folder', 'device']) {
		const inFeedbacks = fields(record.feedbacks, id)
		const inActions = fields(record.actions, id)
		check(`feedbacks have ${id} fields`, inFeedbacks.length > 0, String(inFeedbacks.length))
		check(
			`every ${id} field in a feedback accepts a typed-in value`,
			inFeedbacks.every((f) => f.option.allowCustom === true),
			names(inFeedbacks.filter((f) => !f.option.allowCustom)),
		)
		check(
			`every ${id} field in an action accepts a typed-in value`,
			inActions.every((f) => f.option.allowCustom === true),
			names(inActions.filter((f) => !f.option.allowCustom)),
		)
	}

	const modes = fields(record.actions, 'mode')
	check('there are three mode fields', modes.length === 3, names(modes))
	check(
		'none of them offers an expression',
		modes.every((m) => m.option.disableAutoExpression === true),
		names(modes.filter((m) => !m.option.disableAutoExpression)),
	)
	const pauseAll = modes.find((m) => m.name === 'devices_pause_all')
	check('pausing all devices offers no toggle', !pauseAll?.option.choices.some((c) => c.id === 'toggle'))

	await instance.destroy()
	syncthing.server.close()
}

console.log('8. an unreachable instance reports a connection failure')
{
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)

	// Port 1 refuses immediately.
	await instance.init({ ...baseConfig(1), autoApiKey: false }, true, { apiKey: 'k' })
	await waitFor(() => record.statuses.some((s) => s.status === 'connection_failure'), 'the failure')

	check(
		'the failure is reported',
		record.statuses.some((s) => s.status === 'connection_failure'),
		JSON.stringify(record.statuses),
	)
	check('the connection variable is false', record.variables.connected === 'false')

	await instance.destroy()
}

console.log('9. one failed action does not take the connection down')
{
	const syncthing = await startSyncthing({ requireKey: true })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)
	await instance.init(baseConfig(syncthing.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => record.statuses.at(-1)?.status === 'ok', 'the connection to come up')

	// The fake answers 404 to anything it does not know, as Syncthing does for an unknown folder.
	const before = record.statuses.length
	const published = []
	const publish = context.setVariableValues
	context.setVariableValues = (values) => {
		published.push(values.connected)
		publish(values)
	}
	const options = { folder: 'music-old', mode: 'pause' }
	await record.actions.folder_pause.callback({ options }, {})
	check(
		'the request reached Syncthing',
		syncthing.seen.some((r) => r.path === '/rest/config/folders/music-old'),
	)
	check(
		'the status stays ok throughout',
		record.statuses.slice(before).every((s) => s.status === 'ok'),
		JSON.stringify(record.statuses.slice(before)),
	)
	check('connected is never published as false', !published.includes('false'), JSON.stringify(published))

	// Syncthing being gone is still a connection failure, whoever notices it first.
	syncthing.server.closeAllConnections()
	await new Promise((r) => syncthing.server.close(r))
	await instance.runAction('Rescan', async (api) => void (await api.post('/rest/db/scan')))
	check(
		'an unreachable instance is still reported',
		record.statuses.at(-1)?.status === 'connection_failure',
		JSON.stringify(record.statuses.at(-1)),
	)
	await instance.destroy()
}

console.log('10. a rejected key during an action is still an authentication failure')
{
	const syncthing = await startSyncthing({ requireKey: true })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)
	await instance.init({ ...baseConfig(syncthing.port) }, true, { apiKey: 'wrong' })
	await instance.runAction('Rescan', async (api) => void (await api.post('/rest/db/scan')))
	check(
		'it is reported as such',
		record.statuses.at(-1)?.status === 'authentication_failure',
		JSON.stringify(record.statuses.at(-1)),
	)
	await instance.destroy()
	syncthing.server.close()
}

console.log('11. many folders are read a few at a time')
{
	const folders = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, label: `F${i}` }))
	const syncthing = await startSyncthing({ requireKey: true, folders, folderState: 'starting', statusDelay: 30 })
	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)
	await instance.init(baseConfig(syncthing.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => record.statuses.at(-1)?.status === 'ok', 'the connection to come up')

	check('never more than four at once', syncthing.load.peak <= 4, String(syncthing.load.peak))
	check('but more than one', syncthing.load.peak > 1, String(syncthing.load.peak))
	check('every folder was read', syncthing.load.total === 20, String(syncthing.load.total))
	check('the last folder has its values', record.variables.folder_f19_completion === 100)
	check(
		'the state starting is passed on',
		record.variables.folder_f0_state === 'starting',
		String(record.variables.folder_f0_state),
	)
	await instance.destroy()
	syncthing.server.close()
}

console.log('12. changing the instance during a poll drops the old answers')
{
	const slow = await startSyncthing({ requireKey: true, version: 'v-old', statusDelay: 400 })
	const next = await startSyncthing({ requireKey: true, version: 'v-new' })
	const { context, record } = makeContext()
	const versions = []
	const publish = context.setVariableValues
	context.setVariableValues = (values) => {
		if (values.version) versions.push(values.version)
		publish(values)
	}
	const instance = new ModuleInstance(context)
	await instance.init(baseConfig(slow.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => slow.load.open > 0, 'the slow poll to be under way')
	const changedAt = Date.now()
	await instance.configUpdated(baseConfig(next.port), { apiKey: 'the-real-key' })
	await waitFor(() => record.variables.version === 'v-new', 'the new instance')

	check('the old instance is never published', !versions.includes('v-old'), versions.join(', '))
	check(
		'the new one follows at once, not at the next interval',
		Date.now() - changedAt < 3000,
		String(Date.now() - changedAt),
	)
	check('no event stream is opened on the old one', !slow.seen.some((r) => r.path === '/rest/events'))
	await instance.destroy()
	for (const s of [slow, next]) {
		s.server.closeAllConnections()
		s.server.close()
	}
}

console.log('13. presets of folders with similar names stay apart')
{
	const folders = ['music', 'music-pause', 'music-override', 'music-revert'].map((id) => ({ id, label: id }))
	folders[0].type = 'sendonly'
	const syncthing = await startSyncthing({ requireKey: true, folders })
	const { context, record } = makeContext()
	let structure = []
	const setPresets = context.setPresetDefinitions
	context.setPresetDefinitions = (s, presets) => {
		structure = s
		setPresets(s, presets)
	}
	const instance = new ModuleInstance(context)
	await instance.init(baseConfig(syncthing.port), true, { apiKey: 'the-real-key' })
	await waitFor(() => Object.keys(record.presets).some((id) => id.startsWith('folder_')), 'folder presets')

	const ids = structure.find((s) => s.id === 'folders')?.definitions ?? []
	check('no preset is listed twice', new Set(ids).size === ids.length, ids.join(', '))
	check('four folders, four pause buttons, one override', ids.length === 9, String(ids.length))
	const names = ids.map((id) => record.presets[id]?.name)
	check('the pause button of music exists', names.includes('Folder music: pause'), names.join(', '))
	check('and so does the folder music-pause', names.includes('Folder music-pause'), names.join(', '))
	await instance.destroy()
	syncthing.server.close()
}

console.log('14. a cleared port field means the default port everywhere')
{
	// Requests to the default port are sent to the fake instead, so that a real Syncthing on this
	// machine is left alone. Anything that goes to another port, such as 80, fails.
	const syncthing = await startSyncthing({ requireKey: true, apiKey: 'found-key' })
	const realRequest = http.request
	const ports = new Set()
	http.request = (options, callback) => {
		ports.add(options.port)
		return realRequest({ ...options, port: options.port === 8384 ? syncthing.port : 1 }, callback)
	}
	syncBuiltinESMExports()

	const { context, record } = makeContext()
	const instance = new ModuleInstance(context)
	await instance.init(baseConfig(0), true, { apiKey: '' })
	const cameUp = await waitFor(() => record.statuses.at(-1)?.status === 'ok', 'the connection to come up')
	check('the key is found and the connection comes up', cameUp, JSON.stringify(record.statuses.at(-1)))
	check('only the default port is used', [...ports].join() === '8384', [...ports].join())
	check('the shown address agrees', record.variables.gui_url === 'http://127.0.0.1:8384', record.variables.gui_url)

	await instance.destroy()
	http.request = realRequest
	syncBuiltinESMExports()
	syncthing.server.close()
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
