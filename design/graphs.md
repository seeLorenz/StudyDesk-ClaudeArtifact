# Interactive graphs

Some ideas click only when you see them move: a secant turning into a tangent as $h \to 0$, the kink where $|x|$ stops being differentiable, a curve shifting as a parameter changes. So Claude can put a small interactive graph right into any text it writes in StudyDesk: lessons, Ask answers, side notes and reviews.

## What the student sees

The graph sits right after the paragraph whose step it illustrates, inside the explanation, never as an extra at the end. On wide screens it is a compact figure beside the paragraph it explains, with the text flowing next to it like a figure in a textbook; on phones it sits full width under that paragraph. Under it are sliders for the quantities the idea depends on (such as $h$). Dragging a slider redraws the graph at once. A **Play** button glides the slider for them, so "what happens as $h$ gets smaller" plays out as an animation. Live readouts under the graph show numbers that change with the slider, such as the secant's slope closing in on 2.

### When Claude adds a graph

Graphs are not rare and not a habit: the content decides (Lorenz, 2026-12-03). For each step it writes, Claude asks one question: **does the student have to picture a shape or a change to get this?** That covers how a curve behaves, where it breaks or turns, what happens as something shrinks or grows, how a parameter or an approximation changes a curve, and a slope or an area as the meaning of a formula. If yes, and the drawer can show it, the graph goes right after that step. Every idea that passes gets one, so an analysis lesson may have several and a proof or vocabulary lesson none. A definition, an algebra step, a step in a proof's logic, or a result just computed never gets one.

- **New vs. known skill.** Lessons for a new skill follow the question fully. Practice problems, hints, worked solutions and reviews of a skill the student already learned skip graphs, because a picture they've absorbed only adds reading (expertise reversal). The exception is a mistake about the picture itself, such as a wrong slope sign or a misjudged limit: its fix gets one.
- **Side notes** get one small graph when the question is about a shape or change claim ("why isn't it differentiable here?"), not only when the student asks for a picture.
- **The student's own ask wins**: "show me" adds one, "fewer pictures" drops them.

#### Why this way

- **In the prompt, not code.** Whether a picture helps depends on the concept and the student, which is Claude's job. A separate "graph or not?" call was rejected: it costs a page call and decides nothing the writer can't.
- **No per-student "likes graphs" profile.** Matching explanations to a "visual learner" type isn't backed by research, and slider or Play use is a weak signal (a still look can be enough). The concept decides, with explicit asks on top.
- **No quota.** The earlier "at most one per answer" made graphs rare even where several ideas needed one; the per-step question replaces it. Cost isn't a reason to ration: a graph is a few hundred tokens inside a call that happens anyway.
- **The real limit is the drawer.** It draws only curves in $x$, so statistics, physics and geometry stay nearly graph-free however good the rule is (see Later).

The graph illustrates, the text explains: the text makes its point on its own and never talks about the graph ("The graph shows…"). Curve and line names sit in a small legend under the graph; only points are labelled inside it. Labels placed inside the plot used to collide with each other and with the curves and got cut off at the edge.

### Why beside the text, and not behind a click or in a side column

Clicking a formula already means "ask about this" (select-to-reply works everywhere). Making it also open a graph would overload the click and hide the graph from students who never think to click. Inline graphs are seen by everyone, and Claude decides where one belongs, the same way it decides where a worked example goes. A separate column at the screen's edge was rejected too (Lorenz, 2026-12-01): phones have no room for it, it pulls the picture away from its argument, and it would crowd with side notes.

## How it works

Claude writes a `graph` code block holding a short JSON description, not code. The page draws it.

```graph
{"x": [-1, 3],
 "sliders": [{"name": "h", "min": 0.01, "max": 2, "value": 2}],
 "draw": [
   {"fn": "x^2", "label": "f(x) = x²"},
   {"line": [[1, 1], ["1+h", "(1+h)^2"]], "label": "secant", "dashed": true},
   {"point": [1, 1]}, {"point": ["1+h", "(1+h)^2"]}],
 "show": [{"label": "slope", "value": "((1+h)^2 - 1)/h"}]}
```

- `x`: the visible x-range. Claude picks it so the behaviour the text talks about fills the window.
- `y` (optional, usually left out): the page fits the y-range to what's drawn, at each slider's start and both ends so Play never runs off it. Spikes near an asymptote don't stretch it, and the x-axis is pulled in when it's close anyway. Claude can't evaluate its functions, so its own y-ranges were often mostly empty; it gives `y` only to show one specific region.
- `sliders`: name, range and starting value. Play glides from the starting value to the far end of the range, so Claude picks the direction with the starting value.
- `draw`: `fn` (a curve in x, optionally limited by `domain`), `point` (optionally `hollow` for an excluded point), `line` (through two points, infinite), `segment` (between two points). Each can have a `label` and be `dashed`.
- `show`: readouts, a label and a value.
- Every number can be an expression in `x` and the slider names: `+ - * / ^`, `sin cos tan asin acos atan sinh cosh tanh exp ln log10 sqrt abs floor sign min max`, `pi`, `e`, and implied multiplication (`2x`).

Curves break where the function is undefined or jumps off the window, so $1/(x-4)$ draws as two branches, not one line through the asymptote.

### Why a description and not code Claude writes

The page evaluates the expressions with its own small parser, so text Claude writes can never run as a program in the student's desk. A short description is also cheaper to write than plotting code, and every graph looks the same and follows the light and dark theme.

### Why our own small drawer and not a plotting library

The first version needs curves, points, lines and sliders. A hand-written SVG drawer does that in a few hundred lines with no new dependency. Libraries such as JSXGraph or function-plot would add hundreds of kilobytes to the single-file page, bring their own look, and still need the safe expression parser.

## When something goes wrong

- While an answer is still streaming in, an unfinished graph shows "Drawing the graph…".
- A finished description that can't be drawn (an unknown function, a typo) shows a short note saying so, and the rest of the text stays readable.

## Text around graphs

A graph is not text: select-to-reply ignores it, so note anchors never shift when a graph draws. Its description stays in the message, so Claude sees it when the student asks about a nearby passage. A graph counts as one displayed formula toward a lesson's reading time.

## Later, not in this version

- Asking about a graph directly (click it to open a side note about what it shows).
- Vectors and parametric curves, then charts of data (bars, histograms) for statistics or economics, so courses beyond analysis get graphs too. 3D later still.
- Claude repairing a graph that can't be drawn, the way broken formulas are repaired.
