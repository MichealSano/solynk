const express = require('express');
const router = express.Router();
const AIController = require('./ai.controller');
const { authenticate } = require('../../shared/middleware/auth.middleware');

router.post('/optimize', authenticate, AIController.optimize);
router.post('/recommend', authenticate, AIController.recommend);
router.post('/chat', authenticate, AIController.chat);
router.get('/suggestions/:projectId', authenticate, AIController.getSuggestions);

module.exports = router;
