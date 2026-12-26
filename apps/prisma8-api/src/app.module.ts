import { Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { BenchController } from './bench.controller.js';

@Module({
  controllers: [BenchController],
  providers: [PrismaService],
})
export class AppModule {}
