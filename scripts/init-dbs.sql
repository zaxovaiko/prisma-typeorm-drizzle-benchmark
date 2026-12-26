CREATE DATABASE bench_prisma;
CREATE DATABASE bench_typeorm;
CREATE DATABASE bench_drizzle;
CREATE DATABASE bench_prisma8;
\c bench_prisma
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
\c bench_typeorm
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
\c bench_drizzle
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
\c bench_prisma8
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
