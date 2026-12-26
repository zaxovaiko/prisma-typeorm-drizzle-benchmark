import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { and, or } from '@prisma/orm-postgres/orm-client';
import { PrismaService } from './prisma.service.js';

const toPgIntArray = (ids: number[]) => `{${ids.join(',')}}`;

@Controller()
export class BenchController {
  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    return this.prisma.db;
  }

  private get models() {
    return this.prisma.db.orm.public;
  }

  @Get('health')
  health() {
    return { ok: true, orm: 'prisma8' };
  }

  @Get('users/:id')
  user(@Param('id', ParseIntPipe) id: number) {
    return this.models.User.where({ id }).first();
  }

  @Get('posts/:id/full')
  postFull(@Param('id', ParseIntPipe) id: number) {
    return this.models.Post.where({ id })
      .include('author')
      .include('comments', (comments) =>
        comments
          .include('author')
          .orderBy((c) => c.createdAt.desc())
          .limit(20),
      )
      .include('categories')
      .first();
  }

  @Get('posts')
  async posts(@Query('page') page = '1', @Query('limit') limit = '50') {
    const take = Math.min(Number(limit), 100);
    const skip = (Number(page) - 1) * take;
    const posts = await this.models.Post.include('author')
      .orderBy((p) => p.createdAt.desc())
      .limit(take)
      .offset(skip)
      .all();
    if (!posts.length) return [];
    const counts = await this.models.Comment.where((c) => c.postId.in(posts.map((p) => p.id)))
      .groupBy('postId')
      .aggregate((agg) => ({ n: agg.count() }));
    const byPost = new Map(counts.map((c) => [c.postId, c.n]));
    return posts.map((p) => ({ ...p, commentsCount: byPost.get(p.id) ?? 0 }));
  }

  @Get('search')
  async search(@Query('q') q: string) {
    if (!q) return [];
    const post = this.db.sql.public.Post;
    return this.db.query(
      this.db.raw.sql`
        SELECT id, title, ts_rank(to_tsvector('english', title || ' ' || body), plainto_tsquery('english', ${q})) AS rank
        FROM "Post"
        WHERE to_tsvector('english', title || ' ' || body) @@ plainto_tsquery('english', ${q})
        ORDER BY rank DESC LIMIT 50`
        .returnsRow({ id: post.columns.id, title: post.columns.title, rank: 'pg/float4@1' })
        .build(),
    );
  }

  @Get('users/:id/feed')
  async feed(@Param('id', ParseIntPipe) id: number) {
    const posts = await this.models.Post.where({ authorId: id })
      .orderBy((p) => p.createdAt.desc())
      .limit(20)
      .all();
    if (!posts.length) return [];
    const comment = this.db.sql.public.Comment;
    const rows = await this.db.query(
      this.db.raw.sql`
        SELECT * FROM (
          SELECT c.*, ROW_NUMBER() OVER (PARTITION BY c."postId" ORDER BY c."createdAt" DESC)::int rn
          FROM "Comment" c WHERE c."postId" = ANY(${toPgIntArray(posts.map((p) => p.id))}::int[])
        ) t WHERE rn <= 3`
        .returnsRow({
          id: comment.columns.id,
          body: comment.columns.body,
          postId: comment.columns.postId,
          authorId: comment.columns.authorId,
          createdAt: comment.columns.createdAt,
          rn: 'pg/int4@1',
        })
        .build(),
    );
    const byPost = Map.groupBy(rows, (r) => r.postId);
    return posts.map((p) => ({ ...p, lastComments: byPost.get(p.id) ?? [] }));
  }

  @Post('posts/bulk')
  async bulkInsert(@Body() body: { authorId: number; count?: number }) {
    const count = Math.min(body.count ?? 1000, 5000);
    const data = Array.from({ length: count }, (_, i) => ({
      title: `bulk ${Date.now()}-${i}`,
      body: 'bulk body content for benchmarking purposes',
      authorId: body.authorId,
    }));
    return { count: await this.models.Post.createAndCount(data) };
  }

  @Get('categories/tree')
  categoriesTree() {
    return this.models.Category.include('posts', (posts) =>
      posts
        .include('author')
        .include('comments', (comments) => comments.include('author').limit(3))
        .limit(5),
    )
      .limit(20)
      .all();
  }

  @Get('raw/top-authors')
  topAuthors() {
    const user = this.db.sql.public.User;
    return this.db.query(
      this.db.raw.sql`
        SELECT u.id, u.name, COUNT(p.id)::int AS post_count
        FROM "User" u
        JOIN "Post" p ON p."authorId" = u.id
        GROUP BY u.id, u.name
        ORDER BY post_count DESC
        LIMIT 25`
        .returnsRow({ id: user.columns.id, name: user.columns.name, post_count: 'pg/int4@1' })
        .build(),
    );
  }

  @Get('posts/cursor')
  postsCursor(@Query('cursor') cursor?: string, @Query('limit') limit = '50') {
    const take = Math.min(Number(limit), 100);
    const { Post } = this.models;
    return (cursor ? Post.where((p) => p.id.lt(Number(cursor))) : Post)
      .orderBy((p) => p.id.desc())
      .limit(take)
      .all();
  }

  @Get('posts/filter')
  postsFilter(@Query('term') term = 'alpha') {
    const pattern = `%${term}%`;
    const since = new Date(Date.now() - 30 * 86400_000);
    return this.models.Post.where((p) =>
      and(
        or(p.title.ilike(pattern), p.body.ilike(pattern)),
        p.createdAt.gte(since),
        p.author.some((a) => a.posts.some((other) => other.id.gt(0))),
      ),
    )
      .orderBy((p) => p.createdAt.desc())
      .limit(50)
      .all();
  }

  @Post('posts/delete-by-author/:id')
  async deleteByAuthor(@Param('id', ParseIntPipe) id: number) {
    const stamp = randomUUID();
    await this.models.Post.createAndCount(
      Array.from({ length: 5 }, (_, i) => ({
        title: `del-${id}-${stamp}-${i}`,
        body: 'x',
        authorId: id,
      })),
    );
    const deleted = await this.models.Post.where((p) =>
      and(p.authorId.eq(id), p.title.like(`del-${id}-${stamp}-%`)),
    ).deleteAndCount();
    return { deleted };
  }

  @Post('tx/post-with-comments')
  txPostWithComments(@Body() b: { authorId: number }) {
    return this.db.transaction(async (tx) => {
      const post = await tx.orm.public.Post.create({
        title: `tx ${Date.now()}`,
        body: 'tx body',
        authorId: b.authorId,
      });
      await tx.orm.public.Comment.createAndCount(
        Array.from({ length: 3 }, (_, i) => ({
          body: `c${i}`,
          postId: post.id,
          authorId: b.authorId,
        })),
      );
      return { id: post.id };
    });
  }

  @Get('metrics')
  metrics() {
    const m = process.memoryUsage();
    return {
      rss_mb: +(m.rss / 1048576).toFixed(2),
      heap_used_mb: +(m.heapUsed / 1048576).toFixed(2),
      heap_total_mb: +(m.heapTotal / 1048576).toFixed(2),
      external_mb: +(m.external / 1048576).toFixed(2),
    };
  }
}
