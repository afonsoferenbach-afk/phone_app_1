import { describe, expect, it } from 'vitest';
import { prepareMath } from '../src/web/lib/math.ts';

describe('formulas', () => {
  it.each([
    ['Solve $x$ now', 'Solve $$x$$ now'],
    ['Let $n+1$ and $\\alpha_1$ be', 'Let $$n+1$$ and $$\\alpha_1$$ be'],
    ['So \\(a^2 + b^2\\) it is', 'So $$a^2 + b^2$$ it is'],
    ['\\[\nE = mc^2\n\\]', '\n$$\nE = mc^2\n$$\n'],
    ['1. First:\n   \\[\n   x = 1\n   \\]\n2. Next', '1. First:\n\n   $$\n   x = 1\n   $$\n   \n2. Next'],
    ['- So \\[x\\] it is', '- So\n  $$\n  x\n  $$\n   it is'],
    ['Big: $$\\sum_{i=1}^n i$$', 'Big: $$\\sum_{i=1}^n i$$'],
    ['$$\nx\n$$', '$$\nx\n$$'],
    ['The point $(a, b)$ and $f(x)$', 'The point $$(a, b)$$ and $$f(x)$$'],
    ['$2$ apples, $3x$ pears', '$$2$$ apples, $$3x$$ pears'],
    ['A set $\\{1, 2\\}$ here', 'A set $$\\{1, 2\\}$$ here'],
    ['Price \\$5 and $y$', 'Price \\$5 and $$y$$'],
    ['`$x$` but $y$', '`$x$` but $$y$$'],
    ['```\n$x$\n```\n$y$', '```\n$x$\n```\n$$y$$'],
  ])('%j', (input, output) => expect(prepareMath(input)).toBe(output));

  it.each([
    'It costs $5 to $10.',
    'From $20 (was $30) to $15',
    'I have $5 and you have $6',
    'US$5 and US$6$',
    'Use `$HOME` and `$PATH`',
    '```bash\necho $HOME $PATH $x$\n```',
    '```bash\necho $x$ and still writing',
    'Between $100 million and $200 million',
    'Earn $5k-$10k',
    'Nothing here',
    '$ 5 $',
    'A $1,000 prize and a $500 prize',
    'Costs $5, not $6, ok',
  ])('leaves %j alone', (input) => expect(prepareMath(input)).toBeNull());
});
