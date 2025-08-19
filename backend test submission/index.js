const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { nanoid } = require('nanoid');

const app = express();
const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});

const urls = new Map();
const analytics = new Map();

app.use(cors({
    origin: '*',
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
  }));

// Logging function that makes API call to test server
async function logToServer(stack, level, package, message, metadata = {}) {
  const logData = {
    stack,
    level,
    package,
    message,
    timestamp: new Date().toISOString(),
    metadata
  };

  try {
    // Make API call to the Test Server
    const response = await fetch('http://test-server-url/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(logData)
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
  } catch (error) {
    // Fallback logging if test server is unavailable
    console.error('Failed to send log to test server:', error);
    console.log(`[${level.toUpperCase()}] [${stack}] [${package}] ${message}`, metadata);
  }
}

// Convenience logging methods
const Logger = {
  info: (stack, package, message, metadata) => logToServer(stack, 'info', package, message, metadata),
  warn: (stack, package, message, metadata) => logToServer(stack, 'warn', package, message, metadata),
  error: (stack, package, message, metadata) => logToServer(stack, 'error', package, message, metadata),
  fatal: (stack, package, message, metadata) => logToServer(stack, 'fatal', package, message, metadata),
  debug: (stack, package, message, metadata) => logToServer(stack, 'debug', package, message, metadata)
};

// URL validation functions
function isValidUrl(url) {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

function isValidShortcode(shortcode) {
  const shortcodeRegex = /^[a-zA-Z0-9]{3,20}$/;
  return shortcodeRegex.test(shortcode);
}

// Generate unique shortcode
function generateShortcode() {
  return nanoid(8);
}

// Security middleware
app.use(helmet());

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: {
    error: 'Too many requests',
    message: 'Please try again later'
  }
});
app.use(limiter);

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Request logging middleware
app.use(async (req, res, next) => {
  const start = Date.now();
  
  // Log incoming request
  await Logger.info('backend', 'middleware', 'Incoming request', {
    method: req.method,
    url: req.url,
    ip: req.ip || req.connection.remoteAddress,
    userAgent: req.get('User-Agent')
  });

  // Override res.end to log response
  const originalEnd = res.end;
  res.end = function(chunk, encoding) {
    const duration = Date.now() - start;
    
    Logger.info('backend', 'middleware', 'Request completed', {
      method: req.method,
      url: req.url,
      statusCode: res.statusCode,
      duration: `${duration}ms`
    }).catch(console.error);
    
    originalEnd.call(this, chunk, encoding);
  };

  next();
});

// Health check endpoint
app.get('/health', async (req, res) => {
  try {
    await Logger.info('backend', 'health', 'Health check requested');
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      service: 'AFFORDMED URL Shortener Microservice'
    });
  } catch (error) {
    await Logger.error('backend', 'health', 'Health check failed', { error: error.message });
    res.status(500).json({ status: 'unhealthy', error: error.message });
  }
});

// Root endpoint with service information
app.get('/', async (req, res) => {
  try {
    await Logger.info('backend', 'root', 'Root endpoint accessed');
    res.json({
      service: 'AFFORDMED® URL Shortener Microservice',
      tagline: 'Technology, Innovation & Affordability',
      version: '1.0.0',
      endpoints: {
        'POST /shorturls': 'Create a new shortened URL',
        'GET /shorturls/:shortcode': 'Redirect to original URL',
        'GET /shorturls/:shortcode/stats': 'Get URL analytics',
        'GET /health': 'Service health check'
      },
      documentation: 'This microservice provides URL shortening functionality with analytics capabilities.'
    });
  } catch (error) {
    await Logger.error('backend', 'root', 'Failed to serve root endpoint', { error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/shorturls', async (req, res) => {
  try {
    const { url, validity = 30, shortcode } = req.body;

    // Validate required fields
    if (!url) {
      await Logger.warn('backend', 'routes', 'Missing required field: url', { body: req.body });
      return res.status(400).json({message: 'URL is required to create a short link'});
    }

    // Validate validity period
    if (validity && (typeof validity !== 'number' || validity <= 0)) {
      await Logger.warn('backend', 'routes', 'Invalid validity period', { validity });
      return res.status(400).json({message: 'invalid validity period'});
    }

    // Validate URL
    if (!isValidUrl(url)) {
      await Logger.error('backend', 'routes', 'Invalid URL format', { url });
      return res.status(400).json({message: 'invalid URL format'});
    }

    // Generate or use custom shortcode
    let finalShortcode = shortcode;
    if (!finalShortcode) {
      finalShortcode = generateShortcode();
      while (urls.has(finalShortcode)) {
        finalShortcode = generateShortcode();
      }
    } else {
      // Validate custom shortcode
      if (!isValidShortcode(finalShortcode)) {
        await Logger.error('backend', 'routes', 'Invalid custom shortcode format', { shortcode });
        return res.status(400).json({message: 'invalid shortcode format'});
      }
      
      // Check if custom shortcode already exists
      if (urls.has(finalShortcode)) {
        await Logger.error('backend', 'routes', 'Custom shortcode already exists', { shortcode });
        return res.status(409).json({message: 'shortcode already in use'});
      }
    }

    const expiry = new Date(Date.now() + validity * 60 * 1000);
    console.log(expiry);

    // Store the URL data
    const urlData = {
      originalUrl: url,
      shortcode: finalShortcode,
      createdAt: new Date(),
      expiry,
      validity
    };

    urls.set(finalShortcode, urlData);
    analytics.set(finalShortcode, {
      clicks: 0,
      clickHistory: []
    });

    await Logger.info('backend', 'routes', 'Short URL created successfully', {
      shortcode: finalShortcode,
      originalUrl: url.substring(0, 100) + '...',
      expiry
    });

    res.status(201).json({
      shortLink: `http://localhost:${PORT}/${finalShortcode}`,
      expiry: expiry.toISOString()
    });

  } catch (error) {
    await Logger.error('backend', 'routes', 'Failed to create short URL', {
      error: error.message,
      body: req.body
    });
    res.status(500).json({message: 'failed to create short URL'});
  }
});

// GET /shorturls/:shortcode - Redirect to original URL
app.get('/shorturls/:shortcode', async (req, res) => {
  try {
    const { shortcode } = req.params;

    // Get URL data
    const urlData = urls.get(shortcode);
    
    if (!urlData) {
      await Logger.warn('backend', 'routes', 'Shortcode not found', { shortcode });
      return res.status(404).json({message: 'shortcode not found'});
    }

    // Check if URL has expired
    if (new Date() > urlData.expiry) {
      await Logger.warn('backend', 'routes', 'Short URL has expired', { 
        shortcode, 
        expiry: urlData.expiry 
      });
      return res.status(410).json({
        message: 'The requested short link has expired'});
    }

    // Record click analytics
    const analyticsData = analytics.get(shortcode);
    if (analyticsData) {
      analyticsData.clicks += 1;
      analyticsData.clickHistory.push({
        timestamp: new Date(),
        referrer: req.get('Referer') || 'direct',
        userAgent: req.get('User-Agent') || 'unknown',
        ip: req.ip || req.connection.remoteAddress || 'unknown',
        location: 'unknown'
      });
    }

    await Logger.info('backend', 'routes', 'URL accessed successfully', { 
      shortcode, 
      originalUrl: urlData.originalUrl.substring(0, 100) + '...' 
    });

    // Redirect to original URL
    res.redirect(urlData.originalUrl);

  } catch (error) {
    await Logger.error('backend', 'routes', 'Failed to redirect', {
      error: error.message,
      shortcode: req.params.shortcode
    });
    res.status(500).json({message: 'Failed to redirect to original URL'});
  }
});

// GET /shorturls/:shortcode/stats - Get analytics for a shortcode
app.get('/shorturls/:shortcode/stats', async (req, res) => {
  try {
    const { shortcode } = req.params;

    // Get URL and analytics data
    const urlData = urls.get(shortcode);
    const analyticsData = analytics.get(shortcode);

    if (!urlData || !analyticsData) {
      await Logger.warn('backend', 'routes', 'Analytics not found for shortcode', { shortcode });
      return res.status(404).json({message: 'The requested short link does not exist'});
    }

    await Logger.info('backend', 'routes', 'Analytics retrieved successfully', { shortcode });

    res.json({
      shortcode,
      originalUrl: urlData.originalUrl,
      createdAt: urlData.createdAt,
      expiry: urlData.expiry,
      totalClicks: analyticsData.clicks,
      clickHistory: analyticsData.clickHistory
    });

  } catch (error) {
    await Logger.error('backend', 'routes', 'Failed to get analytics', {
      error: error.message,
      shortcode: req.params.shortcode
    });
    res.status(500).json({message: 'Failed to retrieve analytics'});
  }
});

// 404 handler for undefined routes
app.use('*', async (req, res) => {
  await Logger.warn('backend', 'middleware', 'Route not found', {
    method: req.method,
    url: req.originalUrl,
    ip: req.ip || req.connection.remoteAddress
  });
  
  res.status(404).json({message: 'The requested endpoint does not exist'});
});

// Global error handling middleware
app.use(async (error, req, res, next) => {
  await Logger.error('backend', 'middleware', 'Unhandled error occurred', {
    error: error.message,
    stack: error.stack,
    method: req.method,
    url: req.url,
    ip: req.ip || req.connection.remoteAddress
  });

  res.status(500).json({message: 'An unexpected error occurred'});
});

// Graceful shutdown handling
process.on('SIGTERM', async () => {
  await Logger.info('backend', 'shutdown', 'SIGTERM received, shutting down gracefully');
  process.exit(0);
});

process.on('SIGINT', async () => {
  await Logger.info('backend', 'shutdown', 'SIGINT received, shutting down gracefully');
  process.exit(0);
});
