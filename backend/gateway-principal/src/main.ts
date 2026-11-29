import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { AppModule } from './app.module';
import { leerTrustProxy } from './trust-proxy';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: true, bodyLimit: 10485760, trustProxy: leerTrustProxy() }),
  );

  app.enableCors({
    origin: (process.env.CORS_ORIGIN ?? '*').split(','),
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  });
  app.useWebSocketAdapter(new IoAdapter(app));

  const port = parseInt(process.env.PORT_GT_P ?? '3000', 10);
  await app.listen(port, '0.0.0.0');
  console.log(`Gateway Principal running on http://0.0.0.0:${port}`);
}

bootstrap();
