import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.use(helmet());
  app.enableCors({
    origin: process.env.CLEARINGHOUSE_CORS_ORIGIN
      ? process.env.CLEARINGHOUSE_CORS_ORIGIN.split(',').map((s) => s.trim())
      : true,
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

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

  const port = Number(process.env.PORT || 4100);
  await app.listen(port);
}

void bootstrap();
