import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { and, or } from '@prisma/orm-postgres/orm-client';
import { PrismaService } from './prisma.service.js';

const prepareReads = async ({ db }: PrismaService) => {
  const { User, Post, Comment, Category } = db.orm.public;
  const userColumns = ['id', 'email', 'name', 'createdAt'] as const;
  const [user, userSql, postFull, posts, commentCounts, categoriesTree, postsCursor, postsFilter] = await Promise.all([
    db.prepare({ id: 'pg/int4@1' }, (p) => User.where({ id: p.id }).prepared.first()),
    db.prepare({ id: 'pg/int4@1' }, (p) =>
      db.sql.public.User.select(...userColumns)
        .where((f, fns) => fns.eq(f.id, p.id))
        .limit(1)
        .build(),
    ),
    db.prepare({ id: 'pg/int4@1' }, (p) =>
      Post.where({ id: p.id })
        .include('author')
        .include('comments', (comments) =>
          comments
            .include('author')
            .orderBy((c) => c.createdAt.desc())
            .limit(20),
        )
        .include('categories')
        .prepared.first(),
    ),
    db.prepare({ take: 'pg/int4@1', skip: 'pg/int4@1' }, (p) =>
      Post.include('author')
        .orderBy((post) => post.createdAt.desc())
        .limit(p.take)
        .offset(p.skip)
        .prepared.all(),
    ),
    db.prepare({ ids: { codecId: 'pg/int4@1', many: { elementNullable: false } } }, (p) =>
      db.sql.public.Comment.select((f, fns) => ({ postId: f.postId, n: fns.count(f.id) }))
        .where((f, fns) => fns.in(f.postId, p.ids))
        .groupBy('postId')
        .build(),
    ),
    db.prepare({}, () =>
      Category.include('posts', (nested) =>
        nested
          .include('author')
          .include('comments', (comments) => comments.include('author').limit(3))
          .limit(5),
      )
        .limit(20)
        .prepared.all(),
    ),
    db.prepare({ cursor: 'pg/int4@1', take: 'pg/int4@1' }, (p) =>
      Post.where((post) => post.id.lt(p.cursor))
        .orderBy((post) => post.id.desc())
        .limit(p.take)
        .prepared.all(),
    ),
    db.prepare({ pattern: 'pg/text@1', since: 'pg/timestamp-date@1' }, (p) =>
      Post.where((post) =>
        and(
          or(post.title.ilike(p.pattern), post.body.ilike(p.pattern)),
          post.createdAt.gte(p.since),
          post.author.some((a) => a.posts.some((other) => other.id.gt(0))),
        ),
      )
        .orderBy((post) => post.createdAt.desc())
        .limit(50)
        .prepared.all(),
    ),
  ]);
  return { user, userSql, postFull, posts, commentCounts, categoriesTree, postsCursor, postsFilter };
};

@Controller()
export class PreparedController {
  private readonly reads: ReturnType<typeof prepareReads>;

  constructor(private readonly prisma: PrismaService) {
    this.reads = prepareReads(prisma);
  }

  private get runtime() {
    return this.prisma.db.runtime();
  }

  @Get('prepared/users/:id')
  async user(@Param('id', ParseIntPipe) id: number) {
    return (await this.reads).user.query(this.runtime, { id });
  }

  @Get('prepared-sql/users/:id')
  async userSql(@Param('id', ParseIntPipe) id: number) {
    const [user] = await (await this.reads).userSql.query(this.runtime, { id });
    return user;
  }

  @Get('prepared/posts/:id/full')
  async postFull(@Param('id', ParseIntPipe) id: number) {
    return (await this.reads).postFull.query(this.runtime, { id });
  }

  @Get('prepared/posts')
  async posts(@Query('page') page = '1', @Query('limit') limit = '50') {
    const take = Math.min(Number(limit), 100);
    const reads = await this.reads;
    const posts = await reads.posts.query(this.runtime, { take, skip: (Number(page) - 1) * take });
    if (!posts.length) return [];
    const counts = await reads.commentCounts.query(this.runtime, { ids: posts.map((p) => p.id) });
    const byPost = new Map(counts.map((c) => [c.postId, c.n]));
    return posts.map((p) => ({ ...p, commentsCount: byPost.get(p.id) ?? 0 }));
  }

  @Get('prepared/categories/tree')
  async categoriesTree() {
    return (await this.reads).categoriesTree.query(this.runtime, {});
  }

  @Get('prepared/posts/cursor')
  async postsCursor(@Query('cursor') cursor: string, @Query('limit') limit = '50') {
    const take = Math.min(Number(limit), 100);
    return (await this.reads).postsCursor.query(this.runtime, { cursor: Number(cursor), take });
  }

  @Get('prepared/posts/filter')
  async postsFilter(@Query('term') term = 'alpha') {
    const since = new Date(Date.now() - 30 * 86400_000);
    return (await this.reads).postsFilter.query(this.runtime, { pattern: `%${term}%`, since });
  }
}
