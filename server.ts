import 'dotenv/config';
import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { Server as SocketIOServer } from 'socket.io';
import multer from 'multer';
import { z } from 'zod';
import { eq, and, desc, count } from 'drizzle-orm';
import { db, ensureSchema } from './src/db/index.ts';
import {
  users,
  apiKeys,
  pipelines,
  pipelineNodes,
  pipelineEdges,
  streamIngestEvents,
  yoloModels,
} from './src/db/schema.ts';
import {
  hashPassword,
  verifyPassword,
  signUserToken,
  verifyUserToken,
  setSessionCookie,
  clearSessionCookie,
  requireUserAuth,
  requireIngestApiKey,
  generateApiKey,
} from './server/auth.ts';
import { buildGstLaunchCommand } from './server/gstreamerBuilder.ts';
import { createDefaultPipelineForUser } from './server/defaultPipeline.ts';
import {
  probeRtspStream,
  startPipelineExecution,
  stopPipelineExecution,
  startSinkDebugFeed,
  stopSinkDebugFeed,
  invalidatePipelineRunnerConfig,
} from './server/pipelineRunner.ts';
import { planPipelineNodesWithAi, mapKindMetadata } from './server/aiPipelineAssistant.ts';
import {
  ensureDefaultYoloModelSeeded,
  listAccessibleYoloModels,
  validateAndInspectYoloOnnx,
  resolveSafeCustomModelPath,
  isPathInsideModelsDir,
  evictCachedSession,
  runYoloInferenceOnJpeg,
} from './server/yoloEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const onnxUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 150 * 1024 * 1024, // 150 MB max ONNX model
    files: 1,
  },
});

const PORT = Number(process.env.APP_PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Validation schemas
const registerSchema = z.object({
  email: z.string().trim().email().max(255),
  name: z.string().trim().min(2).max(80),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(128),
});

const createPipelineSchema = z.object({
  name: z.string().trim().min(1).max(120),
  folder: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  seedDefault: z.boolean().optional(),
});

const updatePipelineSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  folder: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  isRunning: z.boolean().optional(),
});

const actionItemSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  detail: z.string().max(400),
  endpoint: z.string().max(300).optional(),
});

const createNodeSchema = z.object({
  kind: z.string().trim().min(1).max(60),
  category: z.enum(['sources', 'processing', 'sinks']),
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().max(160).optional(),
  instructions: z.string().max(2000).optional(),
  x: z.number().int().min(-2000).max(5000),
  y: z.number().int().min(-2000).max(5000),
  width: z.number().int().min(160).max(400).optional(),
  toggleLabel: z.string().max(80).nullable().optional(),
  toggleEnabled: z.boolean().optional(),
  variant: z.enum(['hero-source', 'toggle-card', 'branch-card', 'sink-card', 'standard']).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(actionItemSchema).max(20).optional(),
  connectFromNodeId: z.string().uuid().optional(),
});

const updateNodeSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  subtitle: z.string().max(160).optional(),
  instructions: z.string().max(2000).optional(),
  x: z.number().int().min(-2000).max(5000).optional(),
  y: z.number().int().min(-2000).max(5000).optional(),
  toggleLabel: z.string().max(80).nullable().optional(),
  toggleEnabled: z.boolean().optional(),
  isLocked: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(actionItemSchema).max(20).optional(),
});

const createEdgeSchema = z.object({
  sourceNodeId: z.string().uuid(),
  targetNodeId: z.string().uuid(),
  sourcePort: z.string().max(40).optional(),
  targetPort: z.string().max(40).optional(),
});

const createApiKeySchema = z.object({
  name: z.string().trim().min(2).max(80),
});

const aiChatSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      })
    )
    .max(20)
    .default([]),
});

const yoloDetectionSchema = z.object({
  label: z.string().trim().min(1).max(60),
  confidence: z.number().min(0).max(1),
  bbox: z.tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().min(0).max(1),
  ]),
});

const ingestStreamSchema = z.object({
  pipelineId: z.string().uuid().optional(),
  streamKey: z.string().trim().min(1).max(100),
  sourceUrl: z.string().trim().min(1).max(400),
  targetSinkUrl: z.string().trim().max(400).optional().default(''),
  fps: z.number().min(0).max(240).default(30),
  bitrateKbps: z.number().int().min(0).max(500000).default(4000),
  latencyMs: z.number().min(0).max(60000).default(45),
  frameWidth: z.number().int().min(16).max(8192).default(1920),
  frameHeight: z.number().int().min(16).max(8192).default(1080),
  codec: z.string().trim().min(1).max(40).default('H.264'),
  yoloDetections: z.array(yoloDetectionSchema).max(100).default([]),
  opencvMetrics: z
    .object({
      operation: z.string().max(60).optional(),
      edgeDensity: z.number().min(0).max(1).optional(),
      motionScore: z.number().min(0).max(1).optional(),
      kernelSize: z.number().int().min(1).max(31).optional(),
      roiCount: z.number().int().min(0).max(500).optional(),
      processingMs: z.number().min(0).max(5000).optional(),
    })
    .default({}),
  framePreviewData: z
    .string()
    .max(512000)
    .regex(/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/)
    .optional(),
  status: z.enum(['streaming', 'warning', 'error']).default('streaming'),
});

const ingestBatchSchema = z.object({
  events: z.array(ingestStreamSchema).min(1).max(50),
});

async function startServer() {
  await ensureSchema();
  await ensureDefaultYoloModelSeeded();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    path: '/socket.io',
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        callback(null, true);
      },
      credentials: true,
    },
  });

  // Socket.IO auth middleware
  io.use((socket, next) => {
    const token =
      typeof socket.handshake.auth?.token === 'string'
        ? socket.handshake.auth.token
        : '';
    if (!token) {
      return next(new Error('Unauthorized socket connection'));
    }
    const user = verifyUserToken(token);
    if (!user) {
      return next(new Error('Invalid session token'));
    }
    socket.data.user = user;
    next();
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as { id: string; email: string; name: string };
    socket.join(`user:${user.id}`);

    socket.on('pipeline:join', async (pipelineId: unknown) => {
      if (typeof pipelineId !== 'string') return;
      const [owned] = await db
        .select({ id: pipelines.id })
        .from(pipelines)
        .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, user.id)))
        .limit(1);
      if (owned) {
        socket.join(`pipeline:${pipelineId}`);
      }
    });

    socket.on('pipeline:leave', (pipelineId: unknown) => {
      if (typeof pipelineId === 'string') {
        socket.leave(`pipeline:${pipelineId}`);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 1. User Auth Endpoints (User-based Login)
  // ---------------------------------------------------------------------------
  app.get('/api/auth/bootstrap-status', async (_req, res) => {
    try {
      const [result] = await db.select({ total: count() }).from(users);
      res.json({ hasUsers: Number(result?.total || 0) > 0 });
    } catch (err) {
      console.error('Bootstrap status DB error:', err);
      const message = err instanceof Error ? err.message : 'Database status check failed';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/auth/register', async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid registration input', details: parsed.error.flatten() });
      return;
    }
    const email = parsed.data.email.toLowerCase();

    try {
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }

      const [totalRes] = await db.select({ total: count() }).from(users);
      const isFirstUser = Number(totalRes?.total || 0) === 0;

      const [created] = await db
        .insert(users)
        .values({
          email,
          name: parsed.data.name,
          passwordHash: hashPassword(parsed.data.password),
          role: isFirstUser ? 'admin' : 'operator',
        })
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
        });

      await createDefaultPipelineForUser(created.id, 'Live RTSP workflow');

      const token = signUserToken(created);
      setSessionCookie(res, token);
      res.status(201).json({ user: created, token });
    } catch (err) {
      console.error('Registration error:', err);
      const message = err instanceof Error ? err.message : 'Registration failed';
      res.status(500).json({ error: `Registration failed: ${message}` });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    try {
      const [found] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (!found || !verifyPassword(parsed.data.password, found.passwordHash)) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      const userPayload = {
        id: found.id,
        email: found.email,
        name: found.name,
        role: found.role,
      };
      const token = signUserToken(userPayload);
      setSessionCookie(res, token);
      res.json({ user: userPayload, token });
    } catch {
      res.status(500).json({ error: 'Login failed' });
    }
  });

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireUserAuth, (req, res) => {
    const token = signUserToken(req.user!);
    res.json({ user: req.user, token });
  });

  // ---------------------------------------------------------------------------
  // 2. Pipelines, Nodes, Edges (User Auth Required)
  // ---------------------------------------------------------------------------
  app.get('/api/pipelines', requireUserAuth, async (req, res) => {
    const list = await db
      .select()
      .from(pipelines)
      .where(eq(pipelines.ownerId, req.user!.id))
      .orderBy(desc(pipelines.updatedAt));
    res.json({ pipelines: list });
  });

  app.post('/api/pipelines', requireUserAuth, async (req, res) => {
    const parsed = createPipelineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid pipeline payload' });
      return;
    }

    if (parsed.data.seedDefault !== false) {
      const seeded = await createDefaultPipelineForUser(req.user!.id, parsed.data.name);
      res.status(201).json({
        pipeline: seeded.pipeline,
        nodes: seeded.nodes,
        edges: seeded.edges,
        gstLaunchCommand: buildGstLaunchCommand(seeded.nodes, seeded.edges),
      });
      return;
    }

    const [created] = await db
      .insert(pipelines)
      .values({
        ownerId: req.user!.id,
        name: parsed.data.name,
        folder: parsed.data.folder || 'GStreamer pipeline',
        description: parsed.data.description || '',
      })
      .returning();

    res.status(201).json({
      pipeline: created,
      nodes: [],
      edges: [],
      gstLaunchCommand: 'gst-launch-1.0',
    });
  });

  app.get('/api/pipelines/:id', requireUserAuth, async (req, res) => {
    const pipelineId = req.params.id;
    const [pipeline] = await db
      .select()
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!pipeline) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const nodes = await db
      .select()
      .from(pipelineNodes)
      .where(eq(pipelineNodes.pipelineId, pipelineId));

    const edges = await db
      .select()
      .from(pipelineEdges)
      .where(eq(pipelineEdges.pipelineId, pipelineId));

    const recentEvents = await db
      .select()
      .from(streamIngestEvents)
      .where(eq(streamIngestEvents.ownerId, req.user!.id))
      .orderBy(desc(streamIngestEvents.ingestedAt))
      .limit(40);

    res.json({
      pipeline,
      nodes,
      edges,
      events: recentEvents,
      gstLaunchCommand: buildGstLaunchCommand(nodes, edges),
    });
  });

  app.patch('/api/pipelines/:id', requireUserAuth, async (req, res) => {
    const parsed = updatePipelineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid pipeline update' });
      return;
    }

    const [updated] = await db
      .update(pipelines)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(pipelines.id, req.params.id), eq(pipelines.ownerId, req.user!.id)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    let probeResults = undefined;
    if (parsed.data.isRunning === true) {
      const execResult = await startPipelineExecution(updated.id, req.user!.id, io);
      probeResults = execResult.probeResults;
    } else if (parsed.data.isRunning === false) {
      stopPipelineExecution(updated.id, io, req.user!.id);
    }

    io.to(`pipeline:${updated.id}`).emit('pipeline:updated', updated);
    res.json({ pipeline: updated, probeResults });
  });

  app.post('/api/pipelines/:id/execute', requireUserAuth, async (req, res) => {
    const [owned] = await db
      .select()
      .from(pipelines)
      .where(and(eq(pipelines.id, req.params.id), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const [updated] = await db
      .update(pipelines)
      .set({ isRunning: true, updatedAt: new Date() })
      .where(eq(pipelines.id, owned.id))
      .returning();

    const { probeResults } = await startPipelineExecution(owned.id, req.user!.id, io);
    io.to(`pipeline:${owned.id}`).emit('pipeline:updated', updated);
    res.json({ pipeline: updated, probeResults });
  });

  app.post('/api/rtsp/probe', requireUserAuth, async (req, res) => {
    const url = typeof req.body?.rtspUrl === 'string' ? req.body.rtspUrl.trim() : '';
    if (!url) {
      res.status(400).json({ error: 'rtspUrl is required' });
      return;
    }
    const probe = await probeRtspStream(url);
    res.json({ probe });
  });

  app.post('/api/pipelines/:id/debug-feed/start', requireUserAuth, async (req, res) => {
    const [owned] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, req.params.id), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }
    const width = Number(req.body?.width ?? 864);
    const height = Number(req.body?.height ?? 480);
    startSinkDebugFeed(owned.id, req.user!.id, io, width, height);
    res.json({ ok: true });
  });

  app.post('/api/pipelines/:id/debug-feed/stop', requireUserAuth, async (req, res) => {
    const [owned] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, req.params.id), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);
    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }
    stopSinkDebugFeed(owned.id);
    res.json({ ok: true });
  });

  app.delete('/api/pipelines/:id', requireUserAuth, async (req, res) => {
    const [deleted] = await db
      .delete(pipelines)
      .where(and(eq(pipelines.id, req.params.id), eq(pipelines.ownerId, req.user!.id)))
      .returning({ id: pipelines.id });

    if (!deleted) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }
    res.json({ deletedId: deleted.id });
  });

  app.post('/api/pipelines/:id/nodes', requireUserAuth, async (req, res) => {
    const pipelineId = req.params.id;
    const parsed = createNodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid node payload', details: parsed.error.flatten() });
      return;
    }

    const [owned] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const { connectFromNodeId, ...nodeFields } = parsed.data;
    const [node] = await db
      .insert(pipelineNodes)
      .values({
        pipelineId,
        kind: nodeFields.kind,
        category: nodeFields.category,
        title: nodeFields.title,
        subtitle: nodeFields.subtitle ?? '',
        instructions: nodeFields.instructions ?? '',
        x: nodeFields.x,
        y: nodeFields.y,
        width: nodeFields.width ?? 224,
        toggleLabel: nodeFields.toggleLabel ?? null,
        toggleEnabled: nodeFields.toggleEnabled ?? true,
        variant: nodeFields.variant ?? 'branch-card',
        config: nodeFields.config ?? {},
        actions: nodeFields.actions ?? [],
      })
      .returning();

    let createdEdge = null;
    if (connectFromNodeId) {
      const [sourceNode] = await db
        .select({ id: pipelineNodes.id })
        .from(pipelineNodes)
        .where(and(eq(pipelineNodes.id, connectFromNodeId), eq(pipelineNodes.pipelineId, pipelineId)))
        .limit(1);
      if (sourceNode) {
        const [edge] = await db
          .insert(pipelineEdges)
          .values({
            pipelineId,
            sourceNodeId: sourceNode.id,
            targetNodeId: node.id,
          })
          .returning();
        createdEdge = edge;
        io.to(`pipeline:${pipelineId}`).emit('edge:created', edge);
      }
    }

    invalidatePipelineRunnerConfig(pipelineId);
    io.to(`pipeline:${pipelineId}`).emit('node:created', node);
    res.status(201).json({ node, edge: createdEdge });
  });

  app.patch('/api/pipelines/:id/nodes/:nodeId', requireUserAuth, async (req, res) => {
    const { id: pipelineId, nodeId } = req.params;
    const parsed = updateNodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid node update' });
      return;
    }

    const [owned] = await db
      .select({ id: pipelines.id, isRunning: pipelines.isRunning })
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const [updated] = await db
      .update(pipelineNodes)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(pipelineNodes.id, nodeId), eq(pipelineNodes.pipelineId, pipelineId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Node not found' });
      return;
    }

    invalidatePipelineRunnerConfig(pipelineId);
    io.to(`pipeline:${pipelineId}`).emit('node:updated', updated);

    if (
      owned.isRunning &&
      updated.category === 'sources' &&
      (parsed.data.config !== undefined || parsed.data.toggleEnabled !== undefined)
    ) {
      void startPipelineExecution(pipelineId, req.user!.id, io);
    }

    res.json({ node: updated });
  });

  app.delete('/api/pipelines/:id/nodes/:nodeId', requireUserAuth, async (req, res) => {
    const { id: pipelineId, nodeId } = req.params;
    const [owned] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const [deleted] = await db
      .delete(pipelineNodes)
      .where(and(eq(pipelineNodes.id, nodeId), eq(pipelineNodes.pipelineId, pipelineId)))
      .returning({ id: pipelineNodes.id });

    if (!deleted) {
      res.status(404).json({ error: 'Node not found' });
      return;
    }

    invalidatePipelineRunnerConfig(pipelineId);
    io.to(`pipeline:${pipelineId}`).emit('node:deleted', { id: deleted.id, pipelineId });
    res.json({ deletedId: deleted.id });
  });

  app.post('/api/pipelines/:id/edges', requireUserAuth, async (req, res) => {
    const pipelineId = req.params.id;
    const parsed = createEdgeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid edge payload' });
      return;
    }

    if (parsed.data.sourceNodeId === parsed.data.targetNodeId) {
      res.status(400).json({ error: 'Self-connections are not permitted' });
      return;
    }

    const [owned] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const nodesInPipeline = await db
      .select({ id: pipelineNodes.id })
      .from(pipelineNodes)
      .where(eq(pipelineNodes.pipelineId, pipelineId));

    const validIds = new Set(nodesInPipeline.map((n) => n.id));
    if (!validIds.has(parsed.data.sourceNodeId) || !validIds.has(parsed.data.targetNodeId)) {
      res.status(400).json({ error: 'Both nodes must belong to the pipeline' });
      return;
    }

    const [existingEdge] = await db
      .select()
      .from(pipelineEdges)
      .where(
        and(
          eq(pipelineEdges.pipelineId, pipelineId),
          eq(pipelineEdges.sourceNodeId, parsed.data.sourceNodeId),
          eq(pipelineEdges.targetNodeId, parsed.data.targetNodeId)
        )
      )
      .limit(1);

    if (existingEdge) {
      res.json({ edge: existingEdge });
      return;
    }

    const [edge] = await db
      .insert(pipelineEdges)
      .values({
        pipelineId,
        sourceNodeId: parsed.data.sourceNodeId,
        targetNodeId: parsed.data.targetNodeId,
        sourcePort: parsed.data.sourcePort || 'out',
        targetPort: parsed.data.targetPort || 'in',
      })
      .returning();

    invalidatePipelineRunnerConfig(pipelineId);
    io.to(`pipeline:${pipelineId}`).emit('edge:created', edge);
    res.status(201).json({ edge });
  });

  app.delete('/api/pipelines/:id/edges/:edgeId', requireUserAuth, async (req, res) => {
    const { id: pipelineId, edgeId } = req.params;
    const [owned] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const [deleted] = await db
      .delete(pipelineEdges)
      .where(and(eq(pipelineEdges.id, edgeId), eq(pipelineEdges.pipelineId, pipelineId)))
      .returning({ id: pipelineEdges.id });

    if (!deleted) {
      res.status(404).json({ error: 'Edge not found' });
      return;
    }

    invalidatePipelineRunnerConfig(pipelineId);
    io.to(`pipeline:${pipelineId}`).emit('edge:deleted', { id: deleted.id, pipelineId });
    res.json({ deletedId: deleted.id });
  });

  app.post('/api/pipelines/:id/ai-chat', requireUserAuth, async (req, res) => {
    const pipelineId = req.params.id;
    const parsed = aiChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Chat message is required' });
      return;
    }

    const [owned] = await db
      .select()
      .from(pipelines)
      .where(and(eq(pipelines.id, pipelineId), eq(pipelines.ownerId, req.user!.id)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: 'Pipeline not found' });
      return;
    }

    const existingNodes = await db
      .select()
      .from(pipelineNodes)
      .where(eq(pipelineNodes.pipelineId, pipelineId));

    const existingEdges = await db
      .select()
      .from(pipelineEdges)
      .where(eq(pipelineEdges.pipelineId, pipelineId));

    try {
      const plan = await planPipelineNodesWithAi(
        parsed.data.message,
        parsed.data.history,
        existingNodes.map((n) => ({
          id: n.id,
          kind: n.kind,
          category: n.category,
          title: n.title,
          subtitle: n.subtitle,
          x: n.x,
          y: n.y,
          config: (n.config || {}) as Record<string, unknown>,
        })),
        existingEdges
      );

      const nodeById = new Map<string, (typeof existingNodes)[number]>(
        existingNodes.map((n) => [n.id, n])
      );
      const removedEdgeIds = new Set<string>();
      for (const rem of plan.edgesToRemove || []) {
        const matching = existingEdges.filter(
          (e) => e.sourceNodeId === rem.fromNodeId && e.targetNodeId === rem.toNodeId
        );
        for (const edgeRow of matching) {
          await db
            .delete(pipelineEdges)
            .where(and(eq(pipelineEdges.id, edgeRow.id), eq(pipelineEdges.pipelineId, pipelineId)));
          removedEdgeIds.add(edgeRow.id);
          io.to(`pipeline:${pipelineId}`).emit('edge:deleted', { id: edgeRow.id, pipelineId });
        }
      }

      const survivingExistingEdges = existingEdges.filter((e) => !removedEdgeIds.has(e.id));
      const existingEdgeKeys = new Set<string>(
        survivingExistingEdges.map((e) => `${e.sourceNodeId}->${e.targetNodeId}`)
      );
      const createdNodes: Array<(typeof existingNodes)[number]> = [];
      const createdEdges: Array<(typeof existingEdges)[number]> = [];
      let prevCreatedId: string | null = null;

      const addEdgeIfNew = async (sourceNodeId: string, targetNodeId: string) => {
        if (!sourceNodeId || !targetNodeId || sourceNodeId === targetNodeId) return;
        if (!nodeById.has(sourceNodeId) || !nodeById.has(targetNodeId)) return;
        const key = `${sourceNodeId}->${targetNodeId}`;
        if (existingEdgeKeys.has(key)) return;
        const [edge] = await db
          .insert(pipelineEdges)
          .values({
            pipelineId,
            sourceNodeId,
            targetNodeId,
          })
          .returning();
        existingEdgeKeys.add(key);
        createdEdges.push(edge);
        io.to(`pipeline:${pipelineId}`).emit('edge:created', edge);
      };

      for (let idx = 0; idx < plan.nodesToAdd.length; idx++) {
        const spec = plan.nodesToAdd[idx];
        const meta = mapKindMetadata(spec.kind);
        const shouldChainFromPrev = Boolean(
          prevCreatedId &&
            (spec.chainFromPreviousAdded || (!spec.connectFromNodeId && meta.category !== 'sources'))
        );
        const sourceParentId: string | null = shouldChainFromPrev
          ? prevCreatedId
          : spec.connectFromNodeId || null;
        const parentNode = sourceParentId ? nodeById.get(sourceParentId) : undefined;

        const parentAlreadyHasChild = Boolean(
          parentNode &&
            [...existingEdgeKeys].some((k) => k.startsWith(`${parentNode.id}->`))
        );

        let baseX: number = parentNode
          ? parentAlreadyHasChild
            ? parentNode.x + 260
            : parentNode.x + (idx % 2 === 0 ? 1 : -1) * 12
          : 240 + (idx % 2) * 180;
        let baseY: number = parentNode
          ? parentNode.y + 150
          : existingNodes.reduce((maxY, n) => Math.max(maxY, n.y), 40) + 155 + idx * 155;

        // If splicing inline before an existing downstream node, shift downstream node down if too close
        if (spec.connectToNodeId && nodeById.has(spec.connectToNodeId)) {
          const downstream = nodeById.get(spec.connectToNodeId)!;
          if (parentNode && downstream.y < baseY + 135) {
            const shiftedY = Math.round(baseY + 145);
            const [shifted] = await db
              .update(pipelineNodes)
              .set({ y: shiftedY, updatedAt: new Date() })
              .where(and(eq(pipelineNodes.id, downstream.id), eq(pipelineNodes.pipelineId, pipelineId)))
              .returning();
            if (shifted) {
              nodeById.set(shifted.id, shifted);
              io.to(`pipeline:${pipelineId}`).emit('node:updated', shifted);
            }
          }
          if (parentNode && !parentAlreadyHasChild) {
            baseX = Math.round((parentNode.x + downstream.x) / 2);
          }
        }

        const config: Record<string, unknown> = {};
        if (spec.rtspUrl) config.rtspUrl = spec.rtspUrl;
        if (spec.sinkUrl) config.sinkUrl = spec.sinkUrl;
        if (spec.opencvOperation) config.operation = spec.opencvOperation;
        if (spec.opencvOperation) config.kernelSize = 5;
        if (spec.yoloThreshold !== undefined) config.confidenceThreshold = spec.yoloThreshold;
        if (spec.yoloModel) config.model = spec.yoloModel;
        if (spec.kind === 'yolo-inference') {
          if (config.confidenceThreshold === undefined) config.confidenceThreshold = 0.45;
          if (!config.model) config.model = 'YOLOv8n Default (COCO 80)';
        }
        if (spec.playlistPath) config.playlistPath = spec.playlistPath;
        if (spec.outputPath) config.outputPath = spec.outputPath;
        if (spec.kind === 'decodebin') config.nvdec = true;

        const [createdNode] = await db
          .insert(pipelineNodes)
          .values({
            pipelineId,
            kind: spec.kind,
            category: meta.category,
            title: spec.title,
            subtitle: spec.subtitle,
            instructions: spec.instructions,
            x: Math.round(baseX),
            y: Math.round(baseY),
            width: meta.variant === 'toggle-card' ? 240 : 224,
            toggleLabel: meta.toggleLabel,
            toggleEnabled: true,
            variant: meta.variant,
            config,
            actions: [],
          })
          .returning();

        createdNodes.push(createdNode);
        nodeById.set(createdNode.id, createdNode);
        io.to(`pipeline:${pipelineId}`).emit('node:created', createdNode);

        if (sourceParentId) {
          await addEdgeIfNew(sourceParentId, createdNode.id);
        }

        if (spec.connectToNodeId) {
          await addEdgeIfNew(createdNode.id, spec.connectToNodeId);
        }

        prevCreatedId = createdNode.id;
      }

      for (const edgeSpec of plan.edgesToAdd || []) {
        const srcId =
          edgeSpec.fromNewIndex !== undefined
            ? createdNodes[edgeSpec.fromNewIndex]?.id
            : edgeSpec.fromNodeId;
        const tgtId =
          edgeSpec.toNewIndex !== undefined
            ? createdNodes[edgeSpec.toNewIndex]?.id
            : edgeSpec.toNodeId;
        if (srcId && tgtId) {
          await addEdgeIfNew(srcId, tgtId);
        }
      }

      if (createdNodes.length > 0 || createdEdges.length > 0 || removedEdgeIds.size > 0) {
        invalidatePipelineRunnerConfig(pipelineId);
        if (owned.isRunning && createdNodes.some((n) => n.category === 'sources')) {
          void startPipelineExecution(pipelineId, req.user!.id, io);
        }
      }

      const allNodes = Array.from(nodeById.values());
      const allEdges = [...survivingExistingEdges, ...createdEdges];
      const gstLaunchCommand = buildGstLaunchCommand(allNodes, allEdges);

      res.json({
        reply: plan.reply,
        createdNodes,
        createdEdges,
        removedEdgeIds: Array.from(removedEdgeIds),
        gstLaunchCommand,
      });
    } catch (err) {
      console.error('AI pipeline chat error:', err);
      const message = err instanceof Error ? err.message : 'AI assistant failed';
      const status =
        message.includes('GEMINI_API_KEY')
          ? 503
          : message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
          ? 429
          : 500;
      res.status(status).json({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // 2B. YOLO ONNX Models Registry & Custom Upload with Structure Validation
  // ---------------------------------------------------------------------------
  app.get('/api/yolo-models', requireUserAuth, async (req, res) => {
    const models = await listAccessibleYoloModels(req.user!.id);
    res.json({
      models: models.map((m) => ({
        id: m.id,
        ownerId: m.ownerId,
        name: m.name,
        fileName: m.fileName,
        isDefault: m.isDefault,
        architecture: m.architecture,
        inputName: m.inputName,
        inputShape: m.inputShape,
        inputWidth: m.inputWidth,
        inputHeight: m.inputHeight,
        outputName: m.outputName,
        outputShape: m.outputShape,
        outputLayout: m.outputLayout,
        numClasses: m.numClasses,
        classNames: m.classNames,
        fileSizeBytes: m.fileSizeBytes,
        createdAt: m.createdAt,
      })),
    });
  });

  app.post('/api/yolo-models/upload', requireUserAuth, (req, res) => {
    onnxUpload.single('model')(req, res, async (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({
          error: uploadErr instanceof Error ? uploadErr.message : 'File upload error',
        });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'File model .onnx wajib diupload (field "model").' });
        return;
      }

      const origName = path.basename(req.file.originalname || 'custom-yolo.onnx');
      if (!origName.toLowerCase().endsWith('.onnx')) {
        res.status(400).json({ error: 'Format file harus .onnx (ONNX model).' });
        return;
      }

      let customClasses: string[] | undefined;
      const rawClassNames = typeof req.body?.classNames === 'string' ? req.body.classNames.trim() : '';
      if (rawClassNames) {
        if (rawClassNames.startsWith('[')) {
          try {
            const parsedArr = JSON.parse(rawClassNames);
            if (Array.isArray(parsedArr)) {
              customClasses = parsedArr.map((x) => String(x).trim()).filter(Boolean);
            }
          } catch {
            res.status(400).json({ error: 'Format JSON classNames tidak valid.' });
            return;
          }
        } else {
          customClasses = rawClassNames
            .split(/[,\n]+/)
            .map((s: string) => s.trim())
            .filter(Boolean);
        }
      }

      const validation = await validateAndInspectYoloOnnx(req.file.buffer, customClasses);
      if (!validation.valid || !validation.outputLayout) {
        res.status(400).json({
          error: validation.errors[0] || 'Struktur input/output model ONNX tidak valid untuk YOLO.',
          validation,
        });
        return;
      }

      const modelId = crypto.randomUUID();
      const safeStoragePath = resolveSafeCustomModelPath(`${modelId}.onnx`);
      await fs.promises.writeFile(safeStoragePath, req.file.buffer);

      const displayName =
        typeof req.body?.name === 'string' && req.body.name.trim().length > 0
          ? req.body.name.trim().slice(0, 80)
          : origName.replace(/\.onnx$/i, '').slice(0, 80);

      const [created] = await db
        .insert(yoloModels)
        .values({
          id: modelId,
          ownerId: req.user!.id,
          name: displayName,
          fileName: origName,
          storagePath: safeStoragePath,
          isDefault: false,
          architecture: validation.architecture || 'YOLO ONNX',
          inputName: validation.inputName || 'images',
          inputShape: validation.inputShape || [1, 3, 640, 640],
          inputWidth: validation.inputWidth || 640,
          inputHeight: validation.inputHeight || 640,
          outputName: validation.outputName || 'output0',
          outputShape: validation.outputShape || [1, 84, 8400],
          outputLayout: validation.outputLayout,
          numClasses: validation.numClasses || 80,
          classNames: validation.classNames || [],
          fileSizeBytes: req.file.size,
        })
        .returning();

      res.status(201).json({
        model: {
          id: created.id,
          ownerId: created.ownerId,
          name: created.name,
          fileName: created.fileName,
          isDefault: created.isDefault,
          architecture: created.architecture,
          inputName: created.inputName,
          inputShape: created.inputShape,
          inputWidth: created.inputWidth,
          inputHeight: created.inputHeight,
          outputName: created.outputName,
          outputShape: created.outputShape,
          outputLayout: created.outputLayout,
          numClasses: created.numClasses,
          classNames: created.classNames,
          fileSizeBytes: created.fileSizeBytes,
          createdAt: created.createdAt,
        },
        validation,
      });
    });
  });

  app.delete('/api/yolo-models/:id', requireUserAuth, async (req, res) => {
    const [existing] = await db
      .select()
      .from(yoloModels)
      .where(eq(yoloModels.id, req.params.id))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: 'Model not found' });
      return;
    }
    if (existing.isDefault) {
      res.status(403).json({ error: 'Default platform YOLO model cannot be deleted' });
      return;
    }
    if (existing.ownerId !== req.user!.id) {
      res.status(403).json({ error: 'Not authorized to delete this model' });
      return;
    }

    evictCachedSession(existing.id);
    await db.delete(yoloModels).where(eq(yoloModels.id, existing.id));

    if (isPathInsideModelsDir(existing.storagePath) && fs.existsSync(existing.storagePath)) {
      await fs.promises.unlink(existing.storagePath).catch(() => {});
    }

    res.json({ deletedId: existing.id });
  });

  app.post('/api/yolo-models/infer', requireUserAuth, async (req, res) => {
    const frameData = typeof req.body?.frameData === 'string' ? req.body.frameData : '';
    const match = frameData.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      res.status(400).json({ error: 'Valid data:image/jpeg;base64 frameData is required' });
      return;
    }
    const jpegBuf = Buffer.from(match[1], 'base64');
    if (jpegBuf.length === 0 || jpegBuf.length > 4 * 1024 * 1024) {
      res.status(400).json({ error: 'Frame image size invalid' });
      return;
    }
    const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : null;
    const threshold = Math.max(0.15, Math.min(0.95, Number(req.body?.threshold ?? 0.45)));
    try {
      const result = await runYoloInferenceOnJpeg(modelId, req.user!.id, jpegBuf, threshold);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Inference failed';
      res.status(500).json({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Ingest API Key Management (User Auth Required)
  // ---------------------------------------------------------------------------
  app.get('/api/api-keys', requireUserAuth, async (req, res) => {
    const keys = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        isActive: apiKeys.isActive,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.userId, req.user!.id))
      .orderBy(desc(apiKeys.createdAt));

    res.json({ apiKeys: keys });
  });

  app.post('/api/api-keys', requireUserAuth, async (req, res) => {
    const parsed = createApiKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'API key name must be 2-80 characters' });
      return;
    }

    const { rawKey, keyPrefix, keyHash } = generateApiKey();
    const [created] = await db
      .insert(apiKeys)
      .values({
        userId: req.user!.id,
        name: parsed.data.name,
        keyPrefix,
        keyHash,
        isActive: true,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        isActive: apiKeys.isActive,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      });

    res.status(201).json({
      apiKey: created,
      rawKey, // Shown only once on creation
    });
  });

  app.patch('/api/api-keys/:id', requireUserAuth, async (req, res) => {
    const isActive = Boolean(req.body?.isActive);
    const [updated] = await db
      .update(apiKeys)
      .set({ isActive })
      .where(and(eq(apiKeys.id, req.params.id), eq(apiKeys.userId, req.user!.id)))
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        isActive: apiKeys.isActive,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      });

    if (!updated) {
      res.status(404).json({ error: 'API key not found' });
      return;
    }
    res.json({ apiKey: updated });
  });

  app.delete('/api/api-keys/:id', requireUserAuth, async (req, res) => {
    const [deleted] = await db
      .delete(apiKeys)
      .where(and(eq(apiKeys.id, req.params.id), eq(apiKeys.userId, req.user!.id)))
      .returning({ id: apiKeys.id });

    if (!deleted) {
      res.status(404).json({ error: 'API key not found' });
      return;
    }
    res.json({ deletedId: deleted.id });
  });

  // ---------------------------------------------------------------------------
  // 4. External System Ingest API (API Key Auth Only - Separate from User Auth)
  // ---------------------------------------------------------------------------
  app.get('/api/ingest/health', requireIngestApiKey, async (req, res) => {
    const userPipelines = await db
      .select({
        id: pipelines.id,
        name: pipelines.name,
        isRunning: pipelines.isRunning,
      })
      .from(pipelines)
      .where(eq(pipelines.ownerId, req.ingestAuth!.userId));

    res.json({
      status: 'ready',
      keyName: req.ingestAuth!.keyName,
      pipelines: userPipelines,
    });
  });

  app.post('/api/ingest/stream', requireIngestApiKey, async (req, res) => {
    const parsed = ingestStreamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ingest stream payload', details: parsed.error.flatten() });
      return;
    }

    const data = parsed.data;
    const ownerId = req.ingestAuth!.userId;

    let resolvedPipelineId: string | null = data.pipelineId || null;
    if (resolvedPipelineId) {
      const [owned] = await db
        .select({ id: pipelines.id })
        .from(pipelines)
        .where(and(eq(pipelines.id, resolvedPipelineId), eq(pipelines.ownerId, ownerId)))
        .limit(1);
      if (!owned) {
        res.status(403).json({ error: 'Target pipelineId does not belong to this API key owner' });
        return;
      }
    } else {
      const [firstPipeline] = await db
        .select({ id: pipelines.id })
        .from(pipelines)
        .where(eq(pipelines.ownerId, ownerId))
        .orderBy(desc(pipelines.updatedAt))
        .limit(1);
      resolvedPipelineId = firstPipeline?.id || null;
    }

    const [inserted] = await db
      .insert(streamIngestEvents)
      .values({
        ownerId,
        pipelineId: resolvedPipelineId,
        apiKeyId: req.ingestAuth!.apiKeyId,
        streamKey: data.streamKey,
        sourceUrl: data.sourceUrl,
        targetSinkUrl: data.targetSinkUrl,
        fps: data.fps,
        bitrateKbps: data.bitrateKbps,
        latencyMs: data.latencyMs,
        frameWidth: data.frameWidth,
        frameHeight: data.frameHeight,
        codec: data.codec,
        yoloDetections: data.yoloDetections,
        opencvMetrics: data.opencvMetrics,
        framePreviewData: data.framePreviewData ?? null,
        status: data.status,
      })
      .returning();

    io.to(`user:${ownerId}`).emit('ingest:stream', inserted);
    if (resolvedPipelineId) {
      io.to(`pipeline:${resolvedPipelineId}`).emit('ingest:stream', inserted);
    }

    res.status(201).json({ event: inserted });
  });

  app.post('/api/ingest/batch', requireIngestApiKey, async (req, res) => {
    const parsed = ingestBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ingest batch payload', details: parsed.error.flatten() });
      return;
    }

    const ownerId = req.ingestAuth!.userId;
    const [defaultPipeline] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(eq(pipelines.ownerId, ownerId))
      .orderBy(desc(pipelines.updatedAt))
      .limit(1);

    const rowsToInsert = parsed.data.events.map((ev) => ({
      ownerId,
      pipelineId: ev.pipelineId || defaultPipeline?.id || null,
      apiKeyId: req.ingestAuth!.apiKeyId,
      streamKey: ev.streamKey,
      sourceUrl: ev.sourceUrl,
      targetSinkUrl: ev.targetSinkUrl,
      fps: ev.fps,
      bitrateKbps: ev.bitrateKbps,
      latencyMs: ev.latencyMs,
      frameWidth: ev.frameWidth,
      frameHeight: ev.frameHeight,
      codec: ev.codec,
      yoloDetections: ev.yoloDetections,
      opencvMetrics: ev.opencvMetrics,
      framePreviewData: ev.framePreviewData ?? null,
      status: ev.status,
    }));

    const inserted = await db
      .insert(streamIngestEvents)
      .values(rowsToInsert)
      .returning();

    for (const ev of inserted) {
      io.to(`user:${ownerId}`).emit('ingest:stream', ev);
    }

    res.status(201).json({ count: inserted.length, events: inserted });
  });

  // ---------------------------------------------------------------------------
  // 5. User Telemetry History Read & Clear (User Auth Required)
  // ---------------------------------------------------------------------------
  app.get('/api/ingest/events', requireUserAuth, async (req, res) => {
    const events = await db
      .select()
      .from(streamIngestEvents)
      .where(eq(streamIngestEvents.ownerId, req.user!.id))
      .orderBy(desc(streamIngestEvents.ingestedAt))
      .limit(60);

    res.json({ events });
  });

  app.delete('/api/ingest/events', requireUserAuth, async (req, res) => {
    await db
      .delete(streamIngestEvents)
      .where(eq(streamIngestEvents.ownerId, req.user!.id));
    io.to(`user:${req.user!.id}`).emit('ingest:cleared');
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Dist (Prod)
  // ---------------------------------------------------------------------------
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`GstremerStudio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GstremerStudio server:', err);
  process.exit(1);
});
