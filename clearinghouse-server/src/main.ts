import { configureCommunicationBody } from './common/communication-body';
import { validateSettingsAndGetOrigins } from './common/production-config';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureCommunicationBody(app);
  // Both Compose profiles publish only the edge, which replaces X-Forwarded-For.
  app.set('trust proxy', 1);
  const production = process.env.NODE_ENV === 'production';
  const origins = validateSettingsAndGetOrigins(process.env);
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.enableCors({
    origin: origins ?? true,
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  if (!production) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Saraya National Health Insurance Clearinghouse API')
      .setDescription(
        'Neutral national intermediary for Providers, Private Insurers, PHIF, Operator, and LISA Supervision (HL7 FHIR R4)',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const doc = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/v1/docs', app, doc);
  }

  const port = Number(process.env.PORT || 4100);
  await app.listen(port);
}

void bootstrap();
