import 'dotenv/config';

// Log process exit events for debugging
process.on('exit', (code) => {
  console.error('Process exit event with code:', code);
});

// Log unhandled promise rejections and uncaught exceptions
process.on('unhandledRejection', () => {
  console.error('Unhandled promise rejection; terminating service');
  process.exit(1);
});
process.on('uncaughtException', () => {
  console.error('Uncaught exception; terminating service');
  process.exit(1);
});

import { NestFactory } from '@nestjs/core';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import helmet from 'helmet';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { LoggerService } from './logs/logger.service';
import { AllExceptionsFilter } from './logs/all-exceptions.filter';

async function bootstrap() {
  // bootstrap start
  console.log('Starting bootstrap...');
  let app: INestApplication;
  try {
    console.log('Creating NestFactory...');
    app = await NestFactory.create(AppModule, {
      logger: console,
    });
    console.log('NestFactory created successfully');
    // bootstrap after NestFactory.create
  } catch (err) {
    console.error('Error during NestFactory.create:', err);
    throw err;
  }

  console.log('Setting up logger...');
  app.useLogger(app.get(LoggerService));
  app.useGlobalFilters(new AllExceptionsFilter(app.get(LoggerService)));

  const logger = app.get(LoggerService);
  const workerOnly = process.env.WORKER_ONLY === 'true';

  if (workerOnly) {
    // Worker mode: No HTTP server, only process queue jobs
    await app.init();
    logger.log('🔧 Worker mode: Processing jobs from queue');
    logger.log('HTTP server NOT started');
  } else {
    // API mode: Start HTTP server
    // Security
    app.use(helmet());

    // CORS - configure for your frontend
    app.enableCors({
      origin: process.env.CORS_ORIGIN || 'http://localhost:3001',
      credentials: true,
    });

    // Global validation pipe
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    // Global prefix for all routes
    app.setGlobalPrefix('api/v1');

    // Swagger/OpenAPI Documentation
    const config = new DocumentBuilder()
      .setTitle('LLM Service API')
      .setDescription('API for Large Language Model service endpoints')
      .setVersion('1.0.0')
      .addTag('llm', 'LLM endpoints')
      .addTag('llm-v2', 'LLM v2 endpoints')
      .addTag('ingestion', 'PDF ingestion and job management endpoints')
      .addTag('agent', 'AI agent design generation endpoints')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Supabase access token',
        },
        'JWT-auth',
      )
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);

    // Graceful shutdown
    app.enableShutdownHooks();

    const port = process.env.PORT || 3002;
    // About to call app.listen...
    await app.listen(port, process.env.HOST || '0.0.0.0');
    // app.listen resolved, server should be running.

    logger.log(
      `🚀 API mode: Application is running on: http://localhost:${port}/api/v1`,
    );
    logger.log(`📚 API Documentation: http://localhost:${port}/api/docs`);
  }
}

bootstrap().catch((err) => {
  console.error('Fatal error during bootstrap:', err);
  process.exit(1);
});
