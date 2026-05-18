const { auth } = require('../../config/firebase');
const { query } = require('../../config/database');
const logger = require('../../shared/utils/logger');
const EmailService = require('../../shared/utils/email');

class AuthController {
  /**
   * POST /auth/register
   * Register new user with Firebase + local profile
   */
  static async register(req, res, next) {
    try {
      const { email, password, name, type = 'homeowner' } = req.body;

      // Create Firebase user
      const firebaseUser = await auth.createUser({
        email,
        password,
        displayName: name,
        emailVerified: false,
      });

      // Create local user record
      const userResult = await query(
        `INSERT INTO users (firebase_uid, email, name, type, plan, status)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [firebaseUser.uid, email, name, type, 'free', 'active']
      );

      const user = userResult.rows[0];

      // Create free subscription
      await query(
        `INSERT INTO subscriptions (user_id, plan, price, billing_cycle, status, current_period_start, current_period_end)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '100 years')`,
        [user.id, 'free', 0, 'monthly', 'active']
      );

      // Generate custom token
      const customToken = await auth.createCustomToken(firebaseUser.uid);

      // Send welcome email
      await EmailService.sendWelcomeEmail({ to: email, name });

      logger.info('User registered', { userId: user.id, email });

      res.status(201).json({
        success: true,
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            type: user.type,
            plan: user.plan,
          },
          token: customToken,
        },
      });
    } catch (err) {
      if (err.code === 'auth/email-already-exists') {
        return res.status(409).json({
          success: false,
          error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists.' }
        });
      }
      next(err);
    }
  }

  /**
   * POST /auth/login
   * Verify Firebase token and return user profile
   */
  static async login(req, res, next) {
    try {
      const { idToken } = req.body;

      // Verify Firebase ID token
      const decodedToken = await auth.verifyIdToken(idToken);

      // Get or create user
      let userResult = await query(
        'SELECT * FROM users WHERE firebase_uid = $1',
        [decodedToken.uid]
      );

      let user = userResult.rows[0];

      if (!user) {
        // Auto-create if missing
        const newUser = await query(
          `INSERT INTO users (firebase_uid, email, name, type, plan, status, email_verified)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            decodedToken.uid,
            decodedToken.email,
            decodedToken.name || decodedToken.email.split('@')[0],
            'homeowner',
            'free',
            'active',
            decodedToken.email_verified || false,
          ]
        );
        user = newUser.rows[0];

        // Create subscription
        await query(
          `INSERT INTO subscriptions (user_id, plan, price, billing_cycle, status)
           VALUES ($1, $2, $3, $4, $5)`,
          [user.id, 'free', 0, 'monthly', 'active']
        );
      }

      // Update last login
      await query('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = $1', [user.id]);

      // Get subscription info
      const subResult = await query(
        'SELECT * FROM subscriptions WHERE user_id = $1 AND status = $2 ORDER BY created_at DESC LIMIT 1',
        [user.id, 'active']
      );

      logger.info('User logged in', { userId: user.id });

      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            type: user.type,
            plan: user.plan,
            avatarUrl: user.avatar_url,
            emailVerified: user.email_verified,
          },
          subscription: subResult.rows[0] || null,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /auth/google
   * Google OAuth sign-in
   */
  static async googleSignIn(req, res, next) {
    try {
      const { idToken } = req.body;

      const decodedToken = await auth.verifyIdToken(idToken);

      let userResult = await query(
        'SELECT * FROM users WHERE firebase_uid = $1',
        [decodedToken.uid]
      );

      let user = userResult.rows[0];
      let isNew = false;

      if (!user) {
        isNew = true;
        const newUser = await query(
          `INSERT INTO users (firebase_uid, email, name, avatar_url, type, plan, status, email_verified)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING *`,
          [
            decodedToken.uid,
            decodedToken.email,
            decodedToken.name || decodedToken.email.split('@')[0],
            decodedToken.picture || null,
            'homeowner',
            'free',
            'active',
            true,
          ]
        );
        user = newUser.rows[0];

        await query(
          `INSERT INTO subscriptions (user_id, plan, price, billing_cycle, status)
           VALUES ($1, $2, $3, $4, $5)`,
          [user.id, 'free', 0, 'monthly', 'active']
        );

        await EmailService.sendWelcomeEmail({ to: user.email, name: user.name });
      }

      await query('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = $1', [user.id]);

      res.json({
        success: true,
        data: {
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            type: user.type,
            plan: user.plan,
            avatarUrl: user.avatar_url,
          },
          isNew,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /auth/logout
   */
  static async logout(req, res, next) {
    try {
      // Client-side token invalidation is standard for JWT
      // Optionally revoke Firebase refresh tokens
      if (req.user?.firebase_uid) {
        await auth.revokeRefreshTokens(req.user.firebase_uid);
      }

      res.json({
        success: true,
        message: 'Logged out successfully',
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /auth/forgot-password
   */
  static async forgotPassword(req, res, next) {
    try {
      const { email } = req.body;

      // Generate Firebase password reset link
      const resetLink = await auth.generatePasswordResetLink(email);

      await EmailService.sendPasswordReset({ to: email, resetUrl: resetLink });

      res.json({
        success: true,
        message: 'Password reset email sent',
      });
    } catch (err) {
      // Don't reveal if email exists
      res.json({
        success: true,
        message: 'If an account exists, a reset email has been sent.',
      });
    }
  }

  /**
   * GET /auth/me
   */
  static async getMe(req, res, next) {
    try {
      const userResult = await query(
        `SELECT u.*, s.plan as sub_plan, s.status as sub_status, s.current_period_end
         FROM users u
         LEFT JOIN subscriptions s ON s.user_id = u.id AND s.status = 'active'
         WHERE u.id = $1`,
        [req.user.id]
      );

      const user = userResult.rows[0];

      res.json({
        success: true,
        data: {
          id: user.id,
          name: user.name,
          email: user.email,
          type: user.type,
          plan: user.plan,
          avatarUrl: user.avatar_url,
          location: user.location,
          emailVerified: user.email_verified,
          subscription: {
            plan: user.sub_plan,
            status: user.sub_status,
            expiresAt: user.current_period_end,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PATCH /auth/me
   */
  static async updateMe(req, res, next) {
    try {
      const { name, phone, location, avatarUrl } = req.body;
      const updates = [];
      const values = [];
      let paramCount = 1;

      if (name !== undefined) {
        updates.push(`name = $${paramCount++}`);
        values.push(name);
      }
      if (phone !== undefined) {
        updates.push(`phone = $${paramCount++}`);
        values.push(phone);
      }
      if (location !== undefined) {
        updates.push(`location = $${paramCount++}`);
        values.push(location);
      }
      if (avatarUrl !== undefined) {
        updates.push(`avatar_url = $${paramCount++}`);
        values.push(avatarUrl);
      }

      if (updates.length === 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'No fields to update' }
        });
      }

      values.push(req.user.id);

      const result = await query(
        `UPDATE users SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP
         WHERE id = $${paramCount}
         RETURNING *`,
        values
      );

      // Sync with Firebase
      if (name) {
        await auth.updateUser(req.user.firebase_uid, { displayName: name });
      }

      res.json({
        success: true,
        data: result.rows[0],
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * DELETE /auth/me
   */
  static async deleteAccount(req, res, next) {
    try {
      // Delete from Firebase
      await auth.deleteUser(req.user.firebase_uid);

      // Delete from database (cascades to related tables)
      await query('DELETE FROM users WHERE id = $1', [req.user.id]);

      logger.info('User deleted account', { userId: req.user.id });

      res.json({
        success: true,
        message: 'Account deleted successfully',
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = AuthController;
