import express, { Router } from 'express'
import { track, dashboard } from '../controllers/analyticsController.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

// Public: the website posts a click event before opening the link.
// The browser sends the beacon as `text/plain` (a CORS "simple" request, so it
// needs no preflight and works even from non-whitelisted origins), so parse any
// content type as JSON here. The global `express.json()` already handled real
// `application/json` bodies; body-parser skips a request whose body is parsed.
router.post('/click', express.json({ type: () => true }), track)

// Admin-only: dashboard aggregates.
router.get('/dashboard', requireAuth, dashboard)

export default router
