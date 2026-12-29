import shelf from './src/data/film-shelf.json' with { type: 'json' };
const titles = books => books.map(b => shelf.titles[b.id]).join(' · ');
const first = shelf.output[0];
const reason = first.reasons[0];
const clue = reason.kind === 'cf' ? 'reading patterns' : 'similar book descriptions';
export const routes = ['/', '/lab/', '/paper/', '/about/', '/how/', '/map/', '/shelves/', '/list/', '/book/', '/read/'];
export default {
  name: 'The night library', slug: 'pustak', pages: {story: false},
  film: { duration: 24, featured: {
    title: shelf.titles[first.id],
    connection: reason.kind === 'cf' ? 'Often read with ' + shelf.titles[reason.book] : 'Similar descriptions to ' + shelf.titles[reason.book],
  }, chapters: [
    {id:'atlas', start:0, label:'Atlas', title:'A light for every book', detail:'An atlas opens. Hills of light rise from its pages, one point for each of 100,000 books.', reading:'The hills rise where more works occupy the same neighbourhood. Larger, brighter points mark more popular books in the model. The large clusters labelled here are '+shelf.labels.map(c=>c.label).join(', ')+'. Each light sits at its measured position on the Goodreads map. Slower devices show a fixed sample of those lights or chapter stills.'},
    {id:'shelf', start:5, label:'Shelf', title:'Five books on one shelf', detail:titles(shelf.input), reading:'For this chosen example I gave each book five stars and asked the browser for four picks.'},
    {id:'neighbours', start:11, label:'Neighbours', title:'What belongs beside them?', detail:titles(shelf.output), reading:'Each fan of light traces the largest recorded contribution to one pick. Its brightness follows that contribution. Map distance illustrates shared taste. The scorer combines reading patterns, descriptions and popularity to choose the second shelf.'},
    {id:'reason', start:19, label:'Reason', title:shelf.titles[first.id], detail:'One clue: '+clue+' connect it to '+shelf.titles[reason.book]+'.', reading:'The two shelves settle back into the map. Try a different starting shelf to see what changes.'}
  ], poster:{wide:3.35,tall:2.8,og:18.8,card:18.8},loop:{start:12,length:7} }
};
