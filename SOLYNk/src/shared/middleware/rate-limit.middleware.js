const rateLimit = require('express-rate-limit');
const RedisStore = require('rate-limit-redis');
const redis = require('../../config/redis');

// General API rate limiter
const apiLimiter = rateLimit({
  store: new RedisStore({
    client: redis,
    prefix: 'rl:api:',
  }),
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 15 min
  max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many requests. Please try again later.',
        retryAfter: Math.ceil(req.rateLimit.resetTime / 1000),
      },
    });
  },
});

// Stricter limiter for calculation endpoints
const calculationLimiter = rateLimit({
  store: new RedisStore({
    client: redis,
    prefix: 'rl:calc:',
  }),
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: {
        code: 'CALC_RATE_LIMITED',
        message: 'Calculation limit reached. Upgrade for unlimited calculations.',
        upgradeUrl: '/billing/upgrade',
      },
    });
  },
});

// Auth endpoints limiter (prevent brute force)
const authLimiter = rateLimit({
  store: new RedisStore({
    client: redis,
    prefix: 'rl:auth:',
  }),
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      error: {
        code: 'AUTH_RATE_LIMITED',
        message: 'Too many authentication attempts. Please try again in 15 minutes.',
      },
    });
  },
});

module.exports = { apiLimiter, calculationLimiter, authLimiter };
