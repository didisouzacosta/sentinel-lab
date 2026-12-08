import { type Context, Hono } from 'hono';
import { requireProjectManager } from '../lib/project-access';
import type { AuthContext, Env, Project } from '../types';
import { compatAccess } from './debug-files';

type Variables = {
	auth?: AuthContext;
};

type AppContext = Context<{ Bindings: Env; Variables: Variables }>;

export const sourcemapRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

// Helper to get project and verify access
async function getProjectWithAccess(
	c: AppContext,
	slug: string,
): Promise<{ project: Project; memberRole?: string } | Response> {
	const auth = c.get('auth');
	if (!auth) {
		return c.json({ error: 'unauthorized' }, 401);
	}

	const authStateId = c.env.AUTH_STATE.idFromName('global');
	const authState = c.env.AUTH_STATE.get(authStateId);

	const response = await authState.fetch(
		new Request('http://internal/get-project', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ slug, userId: auth.user.id }),
		}),
	);

	if (!response.ok) {
		return c.json({ error: 'project_not_found' }, 404);
	}

	return response.json();
}

// Upload a source map
// POST /api/projects/:slug/sourcemaps
sourcemapRoutes.post('/:slug/sourcemaps', async (c) => {
	const slug = c.req.param('slug');
	const projectResult = await getProjectWithAccess(c, slug);

	if (projectResult instanceof Response) {
		return projectResult;
	}

	const { project } = projectResult;
	const body = await c.req.json<{ release: string; fileUrl: string; content: string }>();

	const projectStateId = c.env.PROJECT_STATE.idFromName(project.id);
	const projectState = c.env.PROJECT_STATE.get(projectStateId);

	const response = await projectState.fetch(
		new Request('http://internal/sourcemaps/upload', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				release: body.release,
				fileUrl: body.fileUrl,
				content: body.content,
			}),
		}),
	);

	const data = await response.json();
	return c.json(data, response.status as 200 | 400);
});

// List source maps
// GET /api/projects/:slug/sourcemaps
sourcemapRoutes.get('/:slug/sourcemaps', async (c) => {
	const slug = c.req.param('slug');
	const projectResult = await getProjectWithAccess(c, slug);

	if (projectResult instanceof Response) {
		return projectResult;
	}

	const { project } = projectResult;
	const release = c.req.query('release');

	const projectStateId = c.env.PROJECT_STATE.idFromName(project.id);
	const projectState = c.env.PROJECT_STATE.get(projectStateId);

	const response = await projectState.fetch(
		new Request('http://internal/sourcemaps/list', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ release }),
		}),
	);

	const data = await response.json();
	return c.json(data);
});

// Get a source map by release + fileUrl for client-side resolution
// GET /api/projects/:slug/sourcemaps/resolve
sourcemapRoutes.get('/:slug/sourcemaps/resolve', async (c) => {
	const slug = c.req.param('slug');
	const projectResult = await getProjectWithAccess(c, slug);

	if (projectResult instanceof Response) {
		return projectResult;
	}

	const { project } = projectResult;
	const release = c.req.query('release');
	const fileUrl = c.req.query('fileUrl');

	if (!release || !fileUrl) {
		return c.json({ error: 'missing_release_or_file_url' }, 400);
	}

	const projectStateId = c.env.PROJECT_STATE.idFromName(project.id);
	const projectState = c.env.PROJECT_STATE.get(projectStateId);

	const response = await projectState.fetch(
		new Request('http://internal/sourcemaps/get', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ release, fileUrl }),
		}),
	);

	if (!response.ok) {
		const error = await response.json();
		return c.json(error, response.status as 404);
	}

	const data = await response.json();
	return c.json(data);
});

// Delete a source map
// DELETE /api/projects/:slug/sourcemaps/:id
sourcemapRoutes.delete('/:slug/sourcemaps/:id', async (c) => {
	const slug = c.req.param('slug');
	const id = c.req.param('id');

	const projectResult = await getProjectWithAccess(c, slug);
	if (projectResult instanceof Response) {
		return projectResult;
	}

	const { project, memberRole } = projectResult;
	const denied = requireProjectManager(c, memberRole, 'delete source maps');
	if (denied) return denied;

	const projectStateId = c.env.PROJECT_STATE.idFromName(project.id);
	const projectState = c.env.PROJECT_STATE.get(projectStateId);

	const response = await projectState.fetch(
		new Request('http://internal/sourcemaps/delete', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id }),
		}),
	);

	const data = await response.json();
	return c.json(data);
});

/**
 * The same upload and list for CI and scripts, under `/api/0` (mounted
 * before the Sentry-shaped API): `/api/projects/*` sits behind Cloudflare
 * Access in a protected deploy, `/api/0/*` answers to a `wst_` token alone
 * (non-GET needs the `write` scope). The project is its slug or id.
 *
 * The upload takes either the JSON body of the dashboard route
 * (`{release, fileUrl, content}`) or the map itself as the body, with
 * `release` and `fileUrl` in the query, for `curl --data-binary @app.js.map`.
 */
export const sourcemapCompatRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const COMPAT_PATH = '/projects/:org/:project/sourcemaps';

function projectStateOf(c: AppContext, project: Project) {
	return c.env.PROJECT_STATE.get(c.env.PROJECT_STATE.idFromName(project.id));
}

async function compatUpload(c: AppContext): Promise<Response> {
	const access = await compatAccess(c, c.req.param('project') as string);
	if (access instanceof Response) return access;

	let release = c.req.query('release') ?? '';
	let fileUrl = c.req.query('fileUrl') ?? '';
	let content: string;
	if ((c.req.header('Content-Type') ?? '').includes('application/json') && !fileUrl) {
		let body: unknown;
		try {
			body = await c.req.json();
		} catch {
			return c.json({ error: 'invalid_json', message: 'The body is not JSON' }, 400);
		}
		const fields = (body ?? {}) as Record<string, unknown>;
		release = typeof fields.release === 'string' ? fields.release : '';
		fileUrl = typeof fields.fileUrl === 'string' ? fields.fileUrl : '';
		content = typeof fields.content === 'string' ? fields.content : '';
	} else {
		// Any Content-Type (curl --data-binary sends a form type): the bytes are the map.
		content = new TextDecoder().decode(await c.req.arrayBuffer());
	}

	const response = await projectStateOf(c, access.project).fetch(
		new Request('http://internal/sourcemaps/upload', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ release, fileUrl, content }),
		}),
	);
	return c.json(await response.json(), response.status as 200 | 400);
}

async function compatList(c: AppContext): Promise<Response> {
	const access = await compatAccess(c, c.req.param('project') as string);
	if (access instanceof Response) return access;
	const response = await projectStateOf(c, access.project).fetch(
		new Request('http://internal/sourcemaps/list', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ release: c.req.query('release') }),
		}),
	);
	return c.json(await response.json());
}

for (const path of [COMPAT_PATH, `${COMPAT_PATH}/`]) {
	sourcemapCompatRoutes.post(path, compatUpload);
	sourcemapCompatRoutes.get(path, compatList);
}
