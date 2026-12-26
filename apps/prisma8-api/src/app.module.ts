import { Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { BenchController } from './bench.controller.js';
import { PreparedController } from './prepared.controller.js';

@Module({
  controllers: [BenchController, PreparedController],
  providers: [PrismaService],
})
export class AppModule {}
