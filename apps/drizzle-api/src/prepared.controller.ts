import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DrizzleService } from './drizzle.service';
import { comments, posts } from './schema';

const prepareReads = ({ db }: DrizzleService) => ({
  user: db.query.users.findFirst({ where: { id: { eq: sql.placeholder('id') } } }).prepare('user'),
  postFull: db.query.posts
    .findFirst({
      where: { id: { eq: sql.placeholder('id') } },
      with: {
        author: true,
        comments: { with: { author: true }, orderBy: { createdAt: 'desc' }, limit: 20 },
        categories: true,
      },
    })
    .prepare('post_full'),
  posts: db.query.posts
    .findMany({
      with: { author: true },
      orderBy: { createdAt: 'desc' },
      limit: sql.placeholder('take'),
      offset: sql.placeholder('skip'),
    })
    .prepare('posts'),
  commentCounts: db
    .select({ postId: comments.postId, n: sql<number>`COUNT(*)::int` })
    .from(comments)
    .where(sql`${comments.postId} = ANY(${sql.placeholder('ids')}::int[])`)
    .groupBy(comments.postId)
    .prepare('comment_counts'),
  categoriesTree: db.query.categories
    .findMany({
      with: {
        posts: {
          limit: 5,
          with: { author: true, comments: { limit: 3, with: { author: true } } },
        },
      },
      limit: 20,
    })
    .prepare('categories_tree'),
  postsCursor: db.query.posts
    .findMany({
      where: { id: { lt: sql.placeholder('cursor') } },
      orderBy: { id: 'desc' },
      limit: sql.placeholder('take'),
    })
    .prepare('posts_cursor'),
  postsFilter: db.query.posts
    .findMany({
      where: {
        AND: [
          {
            OR: [
              { title: { ilike: sql.placeholder('pattern') } },
              { body: { ilike: sql.placeholder('pattern') } },
            ],
          },
          { createdAt: { gte: sql.placeholder('since') } },
          {
            RAW: (post: typeof posts) =>
              sql`EXISTS (SELECT 1 FROM "Post" pp WHERE pp."authorId" = ${post.authorId} AND pp.id > 0)`,
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
      limit: 50,
    })
    .prepare('posts_filter'),
});

@Controller('prepared')
export class PreparedController {
  private readonly reads: ReturnType<typeof prepareReads>;

  constructor(drizzle: DrizzleService) {
    this.reads = prepareReads(drizzle);
  }

  @Get('users/:id')
  user(@Param('id', ParseIntPipe) id: number) {
    return this.reads.user.execute({ id });
  }

  @Get('posts/:id/full')
  postFull(@Param('id', ParseIntPipe) id: number) {
    return this.reads.postFull.execute({ id });
  }

  @Get('posts')
  async posts(@Query('page') page = '1', @Query('limit') limit = '50') {
    const take = Math.min(Number(limit), 100);
    const rows = await this.reads.posts.execute({ take, skip: (Number(page) - 1) * take });
    if (!rows.length) return [];
    const counts = await this.reads.commentCounts.execute({ ids: rows.map((p) => p.id) });
    const byPost = new Map(counts.map((c) => [c.postId, c.n]));
    return rows.map((p) => ({ ...p, commentsCount: byPost.get(p.id) ?? 0 }));
  }

  @Get('categories/tree')
  categoriesTree() {
    return this.reads.categoriesTree.execute();
  }

  @Get('posts/cursor')
  postsCursor(@Query('cursor') cursor: string, @Query('limit') limit = '50') {
    return this.reads.postsCursor.execute({ cursor: Number(cursor), take: Math.min(Number(limit), 100) });
  }

  @Get('posts/filter')
  postsFilter(@Query('term') term = 'alpha') {
    const since = new Date(Date.now() - 30 * 86400_000);
    return this.reads.postsFilter.execute({ pattern: `%${term}%`, since });
  }
}
