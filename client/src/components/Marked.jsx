import { marks } from '../utils/marks';

/** A card's explanation with its **bold**, *names* and `code` drawn (utils/marks.js). */
const Marked = ({ text }) => marks(text).map((p, i) => {
    const Tag = p.as;
    return Tag ? <Tag key={i} className={Tag === 'strong' ? 'font-semibold text-foreground' : undefined}>{p.text}</Tag> : p.text;
});

export default Marked;
